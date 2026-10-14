// An old workspace can outlive an account configuration. Keep its worker
// visible, but never let a missing account inherit the default connection.
function unavailable() {
  throw new Error('This Codex account is unavailable. Check the connection and try again.')
}
const disconnected = Object.freeze({
  online: false,
  signedIn: false,
  models: Object.freeze([]),
  rpc: unavailable,
  history: unavailable,
  answer: unavailable,
  send: unavailable,
})

export function accountId({ accountId = 'default' } = {}) {
  return accountId
}

export const accountPattern = /^[A-Za-z0-9_-]{1,40}$/

// The caller must resolve a unique historical owner. An omitted binding
// means Default only when both the worker and the attempt agree.
export function attemptAccount(attempt, worker) {
  if (!worker || !attempt || !worker.id || worker.id !== attempt.worker) return
  const id = accountId(attempt)
  if (typeof id === 'string' && accountPattern.test(id) && id === accountId(worker)) return id
}

// A move that closes an interrupted run's decision needs a configured
// recipient. Ordinary queue edits may still wait for a profile to return.
export function hasRecoveryDecision(p, task) {
  return (
    !!task &&
    !p.demo &&
    (task.status === 'failed' || task.status === 'interrupted') &&
    p.issues.some(
      (i) =>
        !i.closed &&
        i.task === task.id &&
        i.worker === task.worker &&
        (i.stop || i.kind === 'interrupted' || i.kind === 'failed'),
    )
  )
}

// Reassignment can leave a different agent's last attempt on the task.
// Recheck only evidence recorded for the agent that would resume it.
export function resumeMatches(worker, attempt) {
  if (!attempt || attempt.worker !== worker.id) return true
  const thread = attempt.recovery?.thread
  if (attempt.provider !== undefined && attempt.provider !== (worker.provider ?? 'codex')) return false
  if (attempt.turn != null || attempt.accountId !== undefined || thread !== undefined) {
    if (!attemptAccount(attempt, worker)) return false
  }
  return thread === undefined || thread === worker.codex
}

// A failed batch is one decision. Validate every recipient, including
// replies beyond the first. A steer need not have its own recorded attempt.
export function resumeDeliveryMatches(worker, issue, messages) {
  const ids = new Set([issue.message, ...(issue.deliveries || [])])
  const found = new Set()
  for (const m of messages) {
    if (!ids.has(m.id)) continue
    if (found.has(m.id) || m.to !== worker.id) return false
    const attempts = m.attempts?.filter((row) => row.id === m.attempt) ?? []
    if (attempts.length > 1) return false
    const [attempt] = attempts
    if (attempt && (attempt.worker !== worker.id || !resumeMatches(worker, attempt))) return false
    found.add(m.id)
  }
  return found.size === ids.size
}

export function belongsTo(client, thread, id) {
  if (!client.accountOf) return id === 'default' && !String(thread).startsWith('acct:')
  try {
    return client.accountOf(thread) === id
  } catch {
    return false
  }
}

// A saved worker predating provider support belongs to Codex. A bare
// account selection for a new worker can still inspect either catalog.
// Null means conflicting ownership, distinct from a removed connection.
function resolve(client, worker) {
  const id = accountId(worker)
  if (worker?.codex && !belongsTo(client, worker.codex, id)) return null
  let target
  try {
    target = client.forAccount ? client.forAccount(id) : id === 'default' ? client : undefined
  } catch {
    return disconnected
  }
  if (!target) return disconnected
  return conflicts(worker, target.provider) ? null : target
}

function conflicts(worker, actual = 'codex') {
  if (!worker || (worker.id === undefined && worker.codex === undefined && worker.provider === undefined))
    return false
  const { provider = 'codex' } = worker
  return (provider !== 'codex' && provider !== 'claude') || provider !== actual
}

// A snapshot can still contain a historical worker after this ID has
// changed providers. Missing accounts are unavailable, not replacements.
// The server separately verifies the conversation handle on every send.
export function profileConflict(worker, account) {
  const id = accountId(worker)
  const { provider = 'codex' } = worker
  return (
    typeof id !== 'string' ||
    !accountPattern.test(id) ||
    (provider !== 'codex' && provider !== 'claude') ||
    (id === 'default' && provider !== 'codex') ||
    (!!account && (account.id !== id || conflicts(worker, account.provider)))
  )
}

// Notification handling and snapshots need only routing metadata. Avoid
// allocating a transport for every packet and every worker in the snapshot.
export function threadAccountMismatch(client, worker) {
  if (!client.providerOf) return resolve(client, worker) === null
  const id = accountId(worker)
  if (worker?.codex && !belongsTo(client, worker.codex, id)) return true
  const actual = client.providerOf(id)
  return actual !== undefined && conflicts(worker, actual)
}

export function transport(client, worker) {
  return resolve(client, worker) ?? disconnected
}

export function catalogFor(client, worker) {
  const scoped = transport(client, worker)
  const catalog = { models: scoped.models, defaultModel: scoped.accountDefault }
  if (scoped.provider === 'claude') catalog.provider = 'claude'
  if (worker && accountId(worker) !== 'default') catalog.accountId = accountId(worker)
  if (!worker && client.accounts) catalog.accounts = client.accounts()
  return catalog
}
