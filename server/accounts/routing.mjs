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
