import { attemptAccount } from './accounts/routing.mjs'

export const identifier = (id) =>
  typeof id === 'string' &&
  id.length > 0 &&
  id.length <= 512 &&
  !/[\s\x00-\x1f\x7f]/.test(id) &&
  id.isWellFormed()
export const timestamp = (at) => Number.isSafeInteger(at) && at > 0 && at <= 8640000000000000

function one(rows, id) {
  if (!Array.isArray(rows)) return
  const matches = rows.filter((row) => row?.id === id)
  if (matches.length === 1) return matches[0]
}

// Historical attempts can belong to a different worker after reassignment.
// Relay attempt IDs are global. Native turn IDs may repeat on different
// accounts only when both historical workers corroborate the bindings.
// Check ownership only. A matching identity alone is never evidence of completion.
export function ownedAttempt(p, scope) {
  if (p.demo || ![p.id, scope.task, scope.attempt, scope.worker, scope.turn].every(identifier)) return
  const task = one(p.tasks, scope.task)
  const worker = one(p.workers, scope.worker)
  const attempt = one(task?.attempts, scope.attempt)
  if (!worker || attempt?.turn !== scope.turn) return
  const account = attemptAccount(attempt, worker)
  if (!account) return
  if (p.messages != null && !Array.isArray(p.messages)) return
  let seen = false
  for (const record of [...p.tasks, ...(p.messages || [])]) {
    if (record?.attempts == null) continue
    if (!Array.isArray(record.attempts)) return
    for (const other of record.attempts) {
      if (!seen && record === task && other === attempt) {
        seen = true
        continue
      }
      if (other?.id === attempt.id) return
      if (other?.turn !== attempt.turn) continue
      if (!identifier(other.worker) || !identifier(other.id)) return
      const owner = attemptAccount(other, one(p.workers, other.worker))
      if (!owner || owner === account) return
    }
  }
  if (seen) return { task, worker, attempt }
}

export function completedAttempt(p, scope) {
  const match = ownedAttempt(p, scope)
  const attempt = match?.attempt
  if (
    attempt?.status !== 'completed' ||
    attempt.recoveredAt != null ||
    attempt.recoveredItem != null ||
    !timestamp(attempt.startedAt) ||
    !timestamp(attempt.endedAt) ||
    attempt.endedAt < attempt.startedAt
  )
    return
  return match
}

// A send-back followed by a reassignment can produce two reviews with the
// same native turn. The other review needs its own unambiguous source.
export function conflictsWithReview(p, task, attempt, other) {
  const receipt = other.revisionReceipt
  if (other.acceptance?.attempt === attempt.id || receipt?.attempt === attempt.id) return true
  if (receipt?.turn !== attempt.turn) return false
  if (!other.closed || other.acceptance || (other.turn != null && other.turn !== receipt.turn)) return true
  return !completedAttempt(p, {
    task: task.id,
    attempt: receipt.attempt,
    worker: other.worker,
    turn: receipt.turn,
  })
}

// The expected outcome belongs to the review even when the provider turn
// cannot be identified. Never search older attempts for matching prose.
export function revisionReceipt(p, t, issue) {
  const receipt = { at: Date.now(), expected: typeof t.expected === 'string' ? t.expected : '' }
  const last = Array.isArray(t.attempts) ? t.attempts.at(-1) : undefined
  const match = completedAttempt(p, {
    task: issue.task,
    worker: issue.worker,
    attempt: last?.id,
    turn: last?.turn,
  })
  if (
    !match ||
    match.task !== t ||
    t.status !== 'blocked' ||
    t.worker !== issue.worker ||
    match.worker.run?.task === t.id ||
    !identifier(issue.id) ||
    one(p.issues, issue.id) !== issue ||
    p.issues.some(
      (other) =>
        other !== issue &&
        other.kind === 'review' &&
        other.task === t.id &&
        (!other.closed || conflictsWithReview(p, t, last, other)),
    ) ||
    typeof issue.result !== 'string' ||
    !issue.result.trim() ||
    issue.result !== t.result ||
    (issue.turn != null && issue.turn !== last.turn) ||
    !last.cwd ||
    last.cwd !== (match.worker.cwd || p.cwd) ||
    !timestamp(issue.at) ||
    issue.at < last.endedAt ||
    issue.at > receipt.at
  )
    return receipt
  return { ...receipt, attempt: last.id, turn: last.turn }
}
