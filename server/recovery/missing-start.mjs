import { isDeepStrictEqual } from 'node:util'
import { attemptAccount, belongsTo } from '../accounts/routing.mjs'
import { assignmentVersion } from '../assignment-version.mjs'
import { withMoveNote } from '../move-note.mjs'
import { moveSubmission } from './move-submission.mjs'
import { batchIntro } from '../conversation.mjs'
import { workerKey } from '../usage/budget.mjs'
import { uniqueWorker } from '../worker-location.mjs'
import { identifier, matchesThread } from './identity.mjs'
import { conflicts, otherAccount, requestOnOtherAccount } from './ownership.mjs'
import { submissionScope } from './submission.mjs'
import { visibleItem } from '../turn-output.mjs'

const limit = 25
const maxItems = 100
const incomplete = {
  truncated: true,
  summary: `Relay needs complete history within ${limit} turns and ${maxItems} items per turn. This attempt may have run. Inspect the original conversation and checkout before retrying.`,
}
const ended = new Set(['completed', 'failed', 'interrupted'])
const supported = new Set(['agentMessage', 'reasoning', 'commandExecution', 'fileChange'])

// A client message ID is not an idempotency key. Require one complete
// history, never just a matching prefix, and its latest initial input.
function latest(page, threadId, cwd, key, prompt) {
  if (!matchesThread(page, threadId) || !Array.isArray(page?.data) || !page.data.length) return
  if (page.data.length > limit) return incomplete
  if (
    page.data.some((turn) => !matchesThread(turn, threadId) || (turn?.cwd !== undefined && turn.cwd !== cwd))
  )
    return
  if (page.truncated === true || (typeof page.nextCursor === 'string' && page.nextCursor.trim()))
    return incomplete
  if (page.nextCursor !== null || page.truncated) return
  const ids = new Set()
  function claim(id) {
    if (!identifier(id) || ids.has(id)) return false
    ids.add(id)
    return true
  }
  for (const turn of page.data) {
    if (
      !claim(turn?.id) ||
      !ended.has(turn.status) ||
      (turn.status === 'completed' && turn.error != null) ||
      turn.itemsView !== 'full' ||
      !Array.isArray(turn.items) ||
      !turn.items.length
    )
      return
    if (turn.truncated === true || turn.items.length > maxItems) return incomplete
    if (turn.truncated) return
    for (const item of turn.items) {
      if (
        !claim(item?.id) ||
        !identifier(item.type) ||
        !matchesThread(item, threadId) ||
        (item.turnId !== undefined && item.turnId !== turn.id) ||
        item.type === 'contextCompaction' ||
        (item.clientId != null && !claim(item.clientId))
      )
        return
    }
  }
  const turn = page.data[0]
  const [first, ...rest] = turn.items
  if (
    first.type !== 'userMessage' ||
    first.clientId !== key ||
    !visibleItem(first) ||
    !Array.isArray(first.content) ||
    first.content.length !== 1 ||
    first.content[0]?.type !== 'text' ||
    first.content[0].text !== prompt ||
    first.content[0].text_elements?.length ||
    first.content[0].textElements?.length ||
    rest.some((item) => !supported.has(item.type) || item.status === 'inProgress' || item.clientId != null)
  )
    return
  return { id: turn.id, status: turn.status, input: first.id, count: page.data.length }
}

function threadState(response, threadId, cwd) {
  const thread = response?.thread
  const { type, activeFlags } = thread?.status ?? {}
  return (
    matchesThread(response, threadId) &&
    thread?.id === threadId &&
    matchesThread(thread, threadId) &&
    thread.cwd === cwd &&
    !thread.archived &&
    !thread.ephemeral &&
    (!thread.turns || (Array.isArray(thread.turns) && !thread.turns.length)) &&
    (thread.updatedAt === undefined || Number.isSafeInteger(thread.updatedAt)) &&
    (type === 'active' ||
      ((type === 'idle' || type === 'notLoaded') &&
        (activeFlags === undefined || (Array.isArray(activeFlags) && !activeFlags.length)))) && {
      type,
      updatedAt: thread.updatedAt,
    }
  )
}

// Reject any existing local claim on the candidate, even where the
// conflicting record lacks sufficient evidence to resolve its account.
function unclaimed(c, { threadId, attempt, record, worker: w }, turn) {
  if (
    [...c.requests.values()].some(
      (r) => r.thread === threadId || (turn && r.turn === turn && !requestOnOtherAccount(c, w, r)),
    ) ||
    [...c.pendingTools.values()].some(({ run }) => run?.key === attempt.id || run?.task === record.id)
  )
    return false
  let owners = 0,
    bindings = 0
  for (const project of c.projects) {
    for (const worker of project.workers) {
      if (worker.codex === threadId) owners++
      if (
        worker.run?.key === attempt.id ||
        (turn && worker.run?.turn === turn && !otherAccount(c, w, worker, worker.codex))
      )
        return false
    }
    for (const rows of [project.tasks, project.messages]) {
      for (const row of rows)
        for (const other of row.attempts ?? []) {
          if (other.id === attempt.id) bindings++
          if (
            turn &&
            other !== attempt &&
            other.turn === turn &&
            conflicts(c, project, w, attempt, other, turn)
          )
            return false
        }
    }
  }
  return owners === 1 && bindings === 1
}

// No Relay turn was bound. Require the original, still-latest dispatch
// reservation and its sole review issue. No turn or authority is inferred.
export async function missingStart(c, p, a, scope) {
  const { worker: w, record: t, attempt, threadId, cwd, account } = scope
  const { version } = attempt.recovery
  const { title, status } = t
  const connection = c.connectionFor(w)
  if (
    typeof title !== 'string' ||
    !title.trim() ||
    !title.isWellFormed() ||
    title.startsWith(batchIntro) ||
    /^Relay (?:message|question|handoff) from /.test(title)
  )
    return
  const initial = submissionScope(p, t, w, attempt, version)
  if (!initial) return
  const proof = attempt.recovery.moveSubmission
  const prompt = withMoveNote(title, attempt.moveNote)
  const from = initial.source?.worker
  const sourceConnection = from && c.connectionFor(from)
  const sameSubmission = () => {
    const fresh = submissionScope(p, t, w, attempt, version)
    if (fresh?.hold !== initial.hold || attempt.recovery.moveSubmission !== proof) return false
    if (!from) return !fresh.source
    const prior = fresh.source?.attempt
    return (
      fresh.source?.worker === from &&
      prior === initial.source.attempt &&
      c.connected(from) &&
      !c.threadActivity.marker(from.codex) &&
      !c.archiving.has(from) &&
      c.connectionFor(from) === sourceConnection &&
      moveSubmission(p, t, w, attempt, fresh.source) === proof &&
      unclaimed(c, { record: t, threadId: from.codex, worker: from, attempt: prior }, prior.turn)
    )
  }
  const current = (turn) => {
    const usage = p.usage?.workers[workerKey(w)]
    const meter = usage?.meter?.attempt
    const chat = w.chat.filter((m) => m.id === attempt.id)
    return (
      a.project === p.id &&
      !p.demo &&
      c.projects.includes(p) &&
      c.projects.filter((x) => x.id === p.id).length === 1 &&
      !c.runtimeWrites.hold(p) &&
      uniqueWorker(p, a.worker) === w &&
      !c.archiving.has(w) &&
      w.codex === threadId &&
      (w.cwd || p.cwd) === cwd &&
      attemptAccount(attempt, w) === account &&
      belongsTo(c.client, threadId, account) &&
      c.connected(w) &&
      c.connectionFor(w) === connection &&
      !c.threadActivity.marker(threadId) &&
      p.tasks.filter((x) => x.id === a.task).length === 1 &&
      p.tasks.includes(t) &&
      t.id === a.task &&
      t.status === status &&
      t.attempts?.at(-1) === attempt &&
      attempt.id === a.attempt &&
      attempt.cwd === cwd &&
      !Object.values(p.calls).some((row) => row?.steer?.attempt === attempt.id) &&
      assignmentVersion(t) === version &&
      usage?.key === attempt.id &&
      usage.startedAt == null &&
      usage.lastTurn == null &&
      meter?.thread === threadId &&
      meter.task === t.id &&
      !meter.delivery &&
      (!turn || !meter.prior.includes(turn)) &&
      (!chat.length || (chat.length === 1 && chat[0].role === 'user' && chat[0].text === prompt)) &&
      sameSubmission() &&
      unclaimed(c, scope, turn)
    )
  }
  if (!current()) return
  const client = c.transport(w)
  const metadata = () => client.rpc('thread/read', { threadId, includeTurns: false })
  const active = () =>
    current()
      ? {
          threadActive: true,
          summary: 'Codex reports activity on this thread. Relay cannot tell which submission is running.',
        }
      : undefined
  const history = async () =>
    latest(
      await client.rpc('thread/turns/list', {
        threadId,
        sortDirection: 'desc',
        itemsView: 'full',
        limit,
      }),
      threadId,
      cwd,
      attempt.id,
      prompt,
    )
  const state = threadState(await metadata(), threadId, cwd)
  if (!state || !current()) return
  if (state.type === 'active') return active
  // Never follow cursors or present a partial page as evidence of a start.
  const limited = () => (current() ? incomplete : undefined)
  const turn = await history()
  if (turn === incomplete) return limited
  if (!turn || !current(turn.id)) return
  const again = threadState(await metadata(), threadId, cwd)
  if (again?.type === 'active') return active
  if (!isDeepStrictEqual(again, state) || !current(turn.id)) return
  // updatedAt can have second precision. Another start can finish between
  // reads without changing it. Recheck uniqueness only for a positive match.
  const confirmation = await history()
  if (confirmation === incomplete) return limited
  if (!isDeepStrictEqual(confirmation, turn)) return
  // Recheck synchronously in the caller, after the last async boundary.
  return () => {
    if (!current(turn.id)) return
    const outcome = turn.status === 'interrupted' ? 'an interrupted' : 'a ' + turn.status
    return {
      startMatch: turn.status,
      summary:
        'Codex recorded ' +
        outcome +
        ' turn for this submission. Check its conversation and checkout before retrying.',
    }
  }
}
