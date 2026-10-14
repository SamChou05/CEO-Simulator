import { accountId, accountPattern, profileConflict, threadAccountMismatch } from './routing.mjs'

const threadId = /^[a-zA-Z0-9_.:-]{1,256}$/
export const invalidThread = () => new Error('Invalid Codex thread ID for this account.')

// Existing databases and the default CLI use the same IDs. The prefix is
// reserved on every native connection, including the default connection.
export function qualify(account, native) {
  if (typeof native !== 'string' || !threadId.test(native) || native.startsWith('acct:'))
    throw invalidThread()
  if (account === 'default') return native
  const id = 'acct:' + account + ':' + Buffer.from(native).toString('base64url')
  if (!threadId.test(id)) throw invalidThread()
  return id
}

export function decode(id) {
  if (typeof id !== 'string' || !threadId.test(id)) throw invalidThread()
  if (!id.startsWith('acct:')) return { account: 'default', native: id }
  const [, account, encoded] = id.split(':')
  if (!accountPattern.test(account) || account === 'default' || !encoded) throw invalidThread()
  const native = Buffer.from(encoded, 'base64url').toString()
  // Node's decoder also accepts noncanonical encodings and trailing garbage.
  if (qualify(account, native) !== id) throw invalidThread()
  return { account, native }
}

// A single Codex connection cannot route qualified handles. A saved
// handle for a removed profile can still be valid for a future queue.
// This check never grants permission to resume, dispatch or receive events.
export function queueAccountMismatch(client, worker) {
  if (profileConflict(worker)) return true
  const id = accountId(worker)
  if (!client.accountOf && !client.forAccount && id !== 'default' && worker.codex) {
    try {
      return decode(worker.codex).account !== id
    } catch {
      return true
    }
  }
  return threadAccountMismatch(client, worker)
}
