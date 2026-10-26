import { accountId, belongsTo } from '../accounts/routing.mjs'
import { identifier } from './identity.mjs'

// Native turn IDs are local to an account. Ignore a collision only when
// the other worker and its routed thread agree on a different account.
export function otherAccount(c, w, owner, thread) {
  return (
    !!owner &&
    identifier(owner.id) &&
    identifier(thread) &&
    owner.codex === thread &&
    accountId(owner) !== accountId(w) &&
    belongsTo(c.client, thread, accountId(owner))
  )
}

export function conflicts(c, p, w, attempt, other, turn = attempt.turn) {
  // Relay attempt IDs must remain unique across accounts.
  if (other.id === attempt.id) return true
  if (other.turn !== turn) return false
  const [owner, duplicate] = p.workers.filter((row) => row.id === other.worker)
  return (
    !identifier(other.id) ||
    !owner ||
    !!duplicate ||
    accountId(other) !== accountId(owner) ||
    (other.recovery?.thread !== undefined && other.recovery.thread !== owner.codex) ||
    !otherAccount(c, w, owner, owner.codex)
  )
}

export function requestOnOtherAccount(c, w, request) {
  const { w: owner, run, thread, turn, issue } = request
  return (
    owner?.run === run &&
    run?.turn === turn &&
    identifier(run.key) &&
    issue?.worker === owner.id &&
    otherAccount(c, w, owner, thread)
  )
}
