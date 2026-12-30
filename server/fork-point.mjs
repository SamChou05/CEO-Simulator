import { confirmSandbox, sandboxOptions } from './agent-modules.mjs'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { checkForkHistory, options } from './codex.mjs'
import { conversation } from './conversation.mjs'
import { dispatchBranches } from './git.mjs'
import { registerWorker } from './profile-write.mjs'
import { checkout } from './turn-context.mjs'
import { check } from './validation.mjs'
import { checkThreadAccount, workerAccount } from './worker-profiles.mjs'

const stale =
  'The original reply changed or is unavailable. Sync the source thread and choose a completed reply again.'
const unavailable =
  'Codex cannot verify this point in the conversation. Choose a completed final reply in a thread with full turn history.'
const mismatch =
  'Codex did not confirm the exact fork. No agent was added. Check the Codex thread list before retrying.'
const identifier = (value) => typeof value === 'string' && value.trim().length > 0

// Use the provider's item identity, never the first matching answer text.
// A turn boundary is inclusive. Any later item in that turn would also copy.
function prefix(turns, item, text) {
  const ids = new Set()
  let endpoint = -1
  check(Array.isArray(turns), unavailable)
  for (const [index, turn] of turns.entries()) {
    check(
      identifier(turn?.id) &&
        !ids.has(turn.id) &&
        turn.itemsView === 'full' &&
        Array.isArray(turn.items) &&
        ['completed', 'failed', 'interrupted'].includes(turn.status),
      unavailable,
    )
    ids.add(turn.id)
    for (const row of turn.items) {
      check(identifier(row?.id) && identifier(row.type), unavailable)
      if (row.type === 'agentMessage') check(typeof row.text === 'string', unavailable)
      if (row.type === 'userMessage')
        check(
          Array.isArray(row.content) &&
            row.content.every(
              (part) => part?.type && (part.type !== 'text' || typeof part.text === 'string'),
            ),
          unavailable,
        )
      if (row.id !== item && row.clientId !== item) continue
      check(
        endpoint < 0 &&
          turn.status === 'completed' &&
          !turn.error &&
          Number.isSafeInteger(turn.completedAt) &&
          turn.completedAt > 0 &&
          Number.isSafeInteger(turn.completedAt * 1000) &&
          row === turn.items.at(-1) &&
          row.type === 'agentMessage' &&
          row.id === item &&
          row.phase === 'final_answer' &&
          row.text === text,
        unavailable,
      )
      endpoint = index
    }
  }
  check(endpoint >= 0, stale)
  return turns.slice(0, endpoint + 1)
}

function metadata(thread, threadId, cwd, parent) {
  check(
    thread?.id === threadId &&
      thread.cwd === cwd &&
      !thread.ephemeral &&
      (thread.status?.type === 'idle' || (!parent && thread.status?.type === 'notLoaded')) &&
      thread.historyMode === 'paginated' &&
      (!parent || thread.forkedFromId === parent),
    parent ? mismatch : unavailable,
  )
}

async function read(client, threadId, cwd, parent) {
  try {
    const response = await client.rpc('thread/read', { threadId, includeTurns: false })
    metadata(response?.thread, threadId, cwd, parent)
    return await client.history(threadId)
  } catch {
    throw new Error(parent ? mismatch : unavailable)
  }
}

function sourceReply(p, w, item) {
  const matches = w.chat.filter((row) => row.id === item)
  const [row] = matches
  check(
    matches.length === 1 &&
      row.role === 'agent' &&
      row.completedReply === true &&
      !row.planningReply &&
      typeof row.text === 'string' &&
      row.text.trim() &&
      !p.tasks.some((t) => t.proposal?.message === item && (t.proposal.worker ?? t.worker) === w.id),
    stale,
  )
  return row.text
}

export async function forkAtReply(c, p, a, fields) {
  const point = a.forkPoint
  check(
    !p.demo &&
      identifier(a.fork) &&
      !a.importId &&
      identifier(point?.item) &&
      typeof point.digest === 'string' &&
      Object.keys(point).length === 2,
    stale,
  )
  const { item, digest } = point
  const workers = p.workers.filter((w) => w.id === a.fork)
  const [source] = workers
  check(workers.length === 1 && identifier(source.codex), stale)
  const threadId = source.codex
  const text = sourceReply(p, source, item)
  check(createHash('sha256').update(JSON.stringify(text)).digest('hex') === digest, stale)
  const cwd = checkout(p, source)
  const connection = c.connectionFor(source)
  const account = c.transport(source)
  const current = () => {
    check(
      account.online &&
        connection === c.connectionFor(source) &&
        workerAccount(c, source) === fields.accountId,
      'The Codex connection changed. Reconnect and review the source thread.',
    )
    check(!c.runtimeWrites.hold(p), 'Resolve the storage warning before forking a thread.')
    check(
      !source.run && !source.archived && !c.archiving.has(source),
      'Wait for the source agent to finish or restore its archived thread.',
    )
    check(
      p.workers.includes(source) &&
        source.codex === threadId &&
        checkout(p, source) === cwd &&
        c.projects.flatMap((project) => project.workers).filter((w) => w.codex === threadId).length === 1 &&
        sourceReply(p, source, item) === text,
      stale,
    )
    check(!p.workers.some((w) => w.id === a.key), 'Worker already exists')
  }
  current()
  const history = await read(c.client, threadId, cwd)
  const expected = prefix(history, item, text)
  checkForkHistory(expected)
  const turn = expected.at(-1)
  check(
    !p.tasks.some((t) => t.planOnly && t.attempts?.some((x) => x.worker === source.id && x.turn === turn.id)),
    stale,
  )
  current()
  dispatchBranches(p.cwd, cwd)
  // No fallback to a full fork. An older app-server can ignore an unknown
  // option, so check the returned history before even naming the child.
  let response, chat
  try {
    response = await c.client.rpc('thread/fork', {
      ...options(cwd),
      ...sandboxOptions(source),
      threadId,
      lastTurnId: turn.id,
      model: c.config(p, fields).model,
      excludeTurns: false,
      deferGoalContinuation: true,
    })
    current()
    confirmSandbox(source, response)
    const child = response?.thread
    check(
      identifier(child?.id) && child.id !== threadId && !c.find(child.id).w && response.cwd === cwd,
      mismatch,
    )
    checkThreadAccount(c, fields.accountId, child.id)
    metadata(child, child.id, cwd, threadId)
    check(isDeepStrictEqual(child.turns, expected), mismatch)
    await c.client.rpc('thread/name/set', { threadId: child.id, name: fields.name })
    current()
    const [original, copy] = await Promise.all([
      read(c.client, threadId, cwd),
      read(c.client, child.id, cwd, threadId),
    ])
    current()
    check(
      !c.find(child.id).w && isDeepStrictEqual(original, history) && isDeepStrictEqual(copy, expected),
      mismatch,
    )
    chat = conversation(copy)
    check(chat.at(-1)?.id === item && new Set(chat.map((row) => row.id)).size === chat.length, mismatch)
  } catch {
    // A lost reply can leave an unassigned Codex thread. Never retry a
    // remote mutation or archive a thread whose identity was not verified.
    throw new Error(mismatch)
  }
  // The provider supplies every chat body. Preserve Relay's exclusion of
  // structured planning replies from normal references and future forks.
  const plans = new Set(source.chat.filter((row) => row.planningReply).map((row) => row.id))
  for (const task of p.tasks)
    if (task.proposal?.message && (task.proposal.worker ?? task.worker) === source.id)
      plans.add(task.proposal.message)
  for (const row of chat)
    if (row.role === 'agent' && plans.has(row.id)) {
      row.planningReply = true
      delete row.completedReply
    }
  try {
    const branch = dispatchBranches(p.cwd, cwd).get(cwd)
    const child = response.thread
    const worker = registerWorker(c, p, a, {
      codex: child.id,
      chat,
      imported: source.imported,
      cwd: source.cwd,
      branch: source.cwd ? branch : undefined,
      ...(source.managedDelegation && { managedDelegation: true }),
      forkPoint: { worker: source.id, turn: turn.id, item, digest, at: turn.completedAt * 1000 },
    })
    c.planning.capture(child.id, response)
    c.threadActivity.reportTier(child.id, response)
    c.loaded.add(child.id)
    return worker.id
  } catch (error) {
    // The fork exists even when a profile change or storage outage makes
    // its final registration fail. A manual retry could create another one.
    throw new Error(
      'Codex created a fork but Relay could not finish adding it. Check the Codex thread list before retrying. ' +
        error.message,
      { cause: error },
    )
  }
}
