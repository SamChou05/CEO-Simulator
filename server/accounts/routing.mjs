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

export function belongsTo(client, thread, id) {
  if (!client.accountOf) return id === 'default' && !String(thread).startsWith('acct:')
  try {
    return client.accountOf(thread) === id
  } catch {
    return false
  }
}

// Use the same account decoder for admission and the read-only preview.
// A new agent has no native thread to verify until the first binding.
export function threadAccountMismatch(client, worker) {
  return !!worker?.codex && !belongsTo(client, worker.codex, accountId(worker))
}

export function transport(client, worker) {
  const id = accountId(worker)
  if (threadAccountMismatch(client, worker)) return disconnected
  if (!client.forAccount) return id === 'default' ? client : disconnected
  try {
    return client.forAccount(id)
  } catch {
    return disconnected
  }
}

export function catalogFor(client, worker) {
  const scoped = transport(client, worker)
  const catalog = { models: scoped.models, defaultModel: scoped.accountDefault }
  if (worker && accountId(worker) !== 'default') catalog.accountId = accountId(worker)
  if (!worker && client.accounts) catalog.accounts = client.accounts()
  return catalog
}
