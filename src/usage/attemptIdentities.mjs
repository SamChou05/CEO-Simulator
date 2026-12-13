import { attemptAccount } from '../../server/accounts/routing.mjs'
import { identifier } from '../../server/attempt-evidence.mjs'

// Mission comparisons and goal usage inspect different subsets of a project.
// Resolve global Relay IDs and account-scoped native turns before filtering.
// Only collisions allocate a list of claimants.
export function attemptConflicts(tasks, messages, workers) {
  const ids = new Map()
  const turns = new Map()
  const collisions = new Map()
  for (const record of [...tasks, ...messages]) {
    for (const a of Array.isArray(record?.attempts) ? record.attempts : []) {
      if (!a) continue
      ids.set(a.id, (ids.get(a.id) ?? 0) + 1)
      if (!identifier(a.turn)) continue
      const first = turns.get(a.turn)
      if (!first) turns.set(a.turn, a)
      else {
        const group = collisions.get(a.turn)
        if (group) group.push(a)
        else collisions.set(a.turn, [first, a])
      }
    }
  }
  // Native IDs are account-local. Only relax a collision when every
  // recorded attempt (including messages) proves a different account.
  for (const [turn, group] of collisions) {
    const accounts = new Set()
    for (const a of group) {
      const account = attemptAccount(a, workers.get(a.worker))
      if (
        !account ||
        accounts.has(account) ||
        ![turn, a.id, a.worker].every(identifier) ||
        ids.get(a.id) !== 1
      ) {
        turns.delete(turn)
        break
      }
      accounts.add(account)
    }
  }
  return (attempt) =>
    !identifier(attempt?.id) ||
    ids.get(attempt.id) !== 1 ||
    (attempt.turn != null && !turns.has(attempt.turn))
}
