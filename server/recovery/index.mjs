import { isAbsolute, relative, resolve, sep } from 'node:path'
import { identifier, matchesItem, matchesThread } from './identity.mjs'
import { missingStart } from './missing-start.mjs'
import { finalText, visibleItem } from '../turn-output.mjs'
import { accountId } from '../accounts/routing.mjs'

const fields = new Set(['type', 'key', 'project', 'worker', 'task', 'message', 'attempt'])
const recoverable = new Set(['failed', 'interrupted'])
const turnPageSize = 25
const maxPages = 4
const maxItems = 40
const maxReply = 2400
const maxFiles = 10

// Resolve every Codex identifier from the saved assignment. A caller cannot
// choose a thread, a remote turn, a checkout, or a pagination cursor.
function binding(p, a) {
  if (
    !p ||
    p.demo ||
    !a ||
    Object.keys(a).some((field) => !fields.has(field)) ||
    (a.type !== undefined && a.type !== 'readRecovery') ||
    (a.project !== undefined && a.project !== p.id) ||
    !identifier(a.worker) ||
    !identifier(a.attempt) ||
    (a.task !== undefined) === (a.message !== undefined) ||
    !identifier(a.task ?? a.message)
  )
    throw new Error('Choose one interrupted task or message in a local project.')

  const worker = p.workers.find((w) => w.id === a.worker)
  const record = a.task
    ? p.tasks.find((t) => t.id === a.task && t.worker === a.worker && recoverable.has(t.status))
    : p.messages.find(
        (m) => m.id === a.message && m.to === a.worker && !m.dismissed && m.attempt === a.attempt,
      )
  const attempt = record?.attempts?.at(-1)
  const cwd = worker?.cwd || p.cwd
  if (
    !worker ||
    worker.archived ||
    worker.run ||
    !attempt ||
    attempt.worker !== worker.id ||
    attempt.id !== a.attempt ||
    !recoverable.has(attempt.status) ||
    !cwd ||
    !isAbsolute(cwd) ||
    attempt.cwd !== cwd ||
    (attempt.turn != null && !identifier(attempt.turn)) ||
    (worker.codex != null && !identifier(worker.codex))
  )
    throw new Error('Choose the latest interrupted or failed attempt on its original worker.')
  // A recorded turn without an account belongs to the legacy default profile.
  if (
    ((attempt.turn != null || attempt.accountId !== undefined) && accountId(attempt) !== accountId(worker)) ||
    (attempt.recovery?.thread !== undefined && attempt.recovery.thread !== worker.codex)
  )
    throw new Error('The original worker no longer matches this account or thread. Review the latest turn.')
  // Copy the bindings: a live worker or its attempt can change in place during an RPC.
  return {
    cwd,
    threadId: worker.codex,
    turnId: attempt.turn,
    account: accountId(worker),
    recordedAccount: attempt.accountId,
    recordedThread: attempt.recovery?.thread,
    worker,
    record,
    attempt,
  }
}

// Bind both the original hold and the latest attempt. Older holds have
// no saved identity of their own, so use the same checks as Check turn.
export function stopBinding(p, issue) {
  const { task, message, worker, stop } = issue
  const attempt =
    stop.attempt ??
    (task ? p.tasks : p.messages).find((x) => x.id === (task || message))?.attempts?.at(-1)?.id
  const scope = binding(p, { worker, attempt, ...(task ? { task } : { message }) })
  if (
    !scope.turnId ||
    !scope.threadId ||
    (stop.thread && scope.threadId !== stop.thread) ||
    (stop.turn && scope.turnId !== stop.turn)
  )
    throw new Error('The original stop no longer matches this thread. Review the latest turn.')
  return scope
}

function milliseconds(value) {
  const ms = value * 1000
  if (Number.isSafeInteger(value) && value >= 0 && ms <= 8640000000000000) return ms
}

// The installed v2 protocol exposes turn IDs separately from turn items.
// A missing turn or a page boundary never proves the request did not execute.
async function findTurn(client, { threadId, turnId }, pages = maxPages) {
  const seen = new Set()
  let cursor
  for (let i = 0; i < pages; i++) {
    const page = await client.rpc('thread/turns/list', {
      threadId,
      sortDirection: 'desc',
      itemsView: 'notLoaded',
      limit: turnPageSize,
      cursor,
    })
    if (!matchesThread(page, threadId)) return { changed: true }
    if (!Array.isArray(page?.data) || page.data.length > turnPageSize) throw new Error()
    if (page.data.some((row) => !matchesThread(row, threadId))) return { changed: true }
    const matches = page.data.filter((turn) => turn?.id === turnId)
    if (matches.length > 1) throw new Error()
    if (matches.length) return { turn: matches[0], newest: i === 0 && page.data[0] === matches[0] }
    cursor = page.nextCursor
    if (cursor == null) return {}
    if (typeof cursor !== 'string' || !cursor || cursor.length > 8192 || seen.has(cursor))
      return { truncated: true }
    seen.add(cursor)
  }
  return { truncated: true }
}

function fileLabel(cwd, path) {
  if (
    typeof path !== 'string' ||
    !path ||
    path.length > 4096 ||
    /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(path)
  )
    return
  const name = relative(cwd, resolve(cwd, path))
  if (name && name !== '..' && !name.startsWith('..' + sep) && !isAbsolute(name) && name.length <= 240)
    return name
}

// Only human-visible reply text and applied file names leave this function.
// Never return prompts, tool payloads, patch content, command output or errors.
async function evidence(client, { threadId, turnId, cwd }) {
  const page = await client.rpc('thread/items/list', {
    threadId,
    turnId,
    sortDirection: 'desc',
    limit: maxItems,
  })
  if (
    !matchesThread(page, threadId) ||
    (page?.turnId !== undefined && page.turnId !== turnId) ||
    !Array.isArray(page?.data)
  )
    throw new Error()
  const files = new Set()
  let truncated = page.nextCursor != null || page.data.length > maxItems
  let final, legacy
  for (const entry of page.data.slice(0, maxItems)) {
    if (entry?.turnId !== turnId) continue
    const item = entry.item
    if (!matchesItem(entry, threadId, turnId)) throw new Error()
    if (!visibleItem(item)) continue
    if (item.type === 'agentMessage' && finalText(item)) {
      if (item.phase === 'final_answer') final ??= item.text
      if (item.phase == null) legacy ??= item.text
    }
    if (item?.type !== 'fileChange' || item.status !== 'completed' || !Array.isArray(item.changes)) continue
    if (item.changes.length > maxFiles) truncated = true
    for (const change of item.changes.slice(0, maxFiles)) {
      const name = fileLabel(cwd, change?.path)
      if (!name || (files.size >= maxFiles && !files.has(name))) truncated = true
      else files.add(name)
    }
  }
  const text = final || legacy || ''
  if (text.length > maxReply) truncated = true
  const reply = text
    .slice(0, maxReply)
    .toWellFormed()
    .replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
  return { files: [...files], reply: reply || undefined, truncated }
}

const summaries = {
  completed: 'Codex recorded this turn as completed. Check its result and checkout before repeating work.',
  active: 'Codex reports this turn is still running. Wait for it to finish before retrying.',
  failed: 'Codex recorded a failed turn. Check for partial changes before retrying.',
  interrupted: 'Codex recorded an interruption. Check for partial changes before retrying.',
  unknown: 'Codex could not confirm the outcome of this turn. Inspect the checkout before retrying.',
}

async function inspect(client, scope, onActive) {
  const { threadId, turnId, cwd } = scope
  if (!turnId || !threadId)
    return { summary: 'Relay did not record both a thread and turn ID. This attempt may have run.' }
  if (client.online === false) return { summary: 'Reconnect Codex to check this turn.' }
  const response = await client.rpc('thread/read', { threadId, includeTurns: false })
  if (!matchesThread(response, threadId) || !matchesThread(response?.thread, threadId)) throw new Error()
  const { thread } = response
  const threadActive = thread?.id === threadId && thread.status?.type === 'active'
  if (threadActive) onActive()
  if (thread?.id !== threadId || thread.cwd !== cwd)
    return { threadActive, summary: 'The Codex thread or checkout no longer matches the stored attempt.' }
  const { turn, newest, truncated, changed } = await findTurn(client, scope)
  if (changed) throw new Error()
  if (!turn)
    return {
      threadActive,
      truncated: !!truncated,
      summary: truncated
        ? 'The turn was outside the available history window. This attempt may have run.'
        : 'Codex has no matching turn in this thread. This attempt may have run.',
    }
  // An old inProgress record after a crash is not evidence of a live worker.
  const state =
    turn.status === 'inProgress' && threadActive && newest
      ? 'active'
      : ['completed', 'failed', 'interrupted'].includes(turn.status)
        ? turn.status
        : 'unknown'
  const result = {
    state,
    summary: summaries[state],
    threadActive,
    startedAt: milliseconds(turn.startedAt),
    completedAt: milliseconds(turn.completedAt),
  }
  if (state === 'unknown') return result
  try {
    return { ...result, ...(await evidence(client, scope)) }
  } catch {
    // A valid turn status survives unavailable item details. Never expose the
    // underlying RPC exception, which may contain paths or transcript text.
    return { ...result, truncated: true }
  }
}

export async function readRecovery(client, p, a, onActive, coordinator) {
  const scope = binding(p, a)
  const recheck = () => {
    const current = binding(p, a)
    if (
      current.account !== scope.account ||
      current.recordedAccount !== scope.recordedAccount ||
      current.recordedThread !== scope.recordedThread ||
      current.threadId !== scope.threadId ||
      current.turnId !== scope.turnId ||
      current.cwd !== scope.cwd
    )
      throw new Error('The thread changed during the check. Refresh the assignment.')
  }
  let result,
    active = false
  try {
    const confirm =
      coordinator && a.task && scope.turnId === undefined && scope.attempt.recovery
        ? await missingStart(coordinator, p, a, scope)
        : undefined
    result =
      confirm?.() ??
      (await inspect(client, scope, () => {
        // A later history error cannot erase direct evidence of activity.
        recheck()
        active = true
        onActive?.(scope)
      }))
  } catch {
    result = {
      summary: 'Codex turn history is unavailable. Reconnect or check again later.',
      threadActive: active,
    }
  }
  // A concurrent resume, reassignment or replacement invalidates the lookup.
  recheck()
  return {
    state: 'unknown',
    summary: summaries.unknown,
    attempt: a.attempt,
    turn: scope.turnId,
    files: [],
    truncated: false,
    checkedAt: Date.now(),
    ...result,
  }
}

// Inspect only the bound thread and recent turn IDs for a live stop
// or its recovery, never the items. A slow lookup must not prevent
// explicit recovery. Preserve a positive active signal even if history hangs.
export async function readStopState(client, { threadId, turnId, cwd }, onActive) {
  let timer,
    expired = false,
    fallback = 'unknown'
  async function probe() {
    const response = await client.rpc('thread/read', { threadId, includeTurns: false })
    if (expired) return fallback
    if (!matchesThread(response, threadId) || !matchesThread(response?.thread, threadId)) return 'changed'
    const { thread } = response
    if (!thread?.id) return thread?.status?.type === 'active' ? 'busy' : fallback
    if (thread.id !== threadId) return 'changed'
    if (thread.status?.type === 'active') {
      fallback = 'busy'
      onActive?.()
    }
    if (!thread.cwd) return fallback
    if (thread.cwd !== cwd) return fallback === 'busy' ? fallback : 'changed'
    const { turn, newest, changed } = await findTurn(client, { threadId, turnId }, 1)
    if (changed) return 'changed'
    if (fallback === 'busy' && newest && turn?.status === 'inProgress') return 'active'
    if (thread.status?.type === 'idle' && ['completed', 'failed', 'interrupted'].includes(turn?.status))
      return turn.status
    return fallback
  }
  try {
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => {
        expired = true
        resolve(fallback)
      }, 3000)
    })
    return await Promise.race([probe(), deadline])
  } catch {
    return fallback
  } finally {
    clearTimeout(timer)
  }
}
