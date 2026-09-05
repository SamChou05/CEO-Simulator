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
// A command or review must never link to an ID reused in another turn.
export function completedAttempt(p, scope) {
  if (p.demo || ![p.id, scope.task, scope.attempt, scope.worker, scope.turn].every(identifier)) return
  const task = one(p.tasks, scope.task)
  const worker = one(p.workers, scope.worker)
  const attempt = one(task?.attempts, scope.attempt)
  if (
    !worker ||
    attempt?.status !== 'completed' ||
    attempt.worker !== worker.id ||
    attempt.turn !== scope.turn ||
    attempt.recoveredAt != null ||
    attempt.recoveredItem != null ||
    !timestamp(attempt.startedAt) ||
    !timestamp(attempt.endedAt) ||
    attempt.endedAt < attempt.startedAt
  )
    return
  if (p.messages != null && !Array.isArray(p.messages)) return
  for (const record of [...p.tasks, ...(p.messages || [])]) {
    if (record?.attempts == null) continue
    if (!Array.isArray(record.attempts)) return
    for (const other of record.attempts) {
      if (record === task && other === attempt) continue
      if (other?.id === attempt.id || other?.turn === attempt.turn) return
    }
  }
  return { task, worker, attempt }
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
        (!other.closed ||
          other.revisionReceipt?.attempt === last.id ||
          other.revisionReceipt?.turn === last.turn ||
          other.acceptance?.attempt === last.id),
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
