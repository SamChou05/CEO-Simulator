// Shared by both move forms and the final server check. Editing the goal,
// queuing a retry or failing to connect on that retry cannot erase the last
// unconfirmed actions. Stop at a completed attempt, never infer side effects
// from checkout dirtiness, a worker's report or a lost connection alone.
export function moveOutcomes(p, task, worker, owner, type, evidence = []) {
  if (p.demo || !task || task.planOnly || worker === task.worker) return
  const attempts = task.attempts ?? []
  const rows = []
  for (let index = attempts.length - 1; index >= 0; index--) {
    const attempt = attempts[index]
    if (attempt.status === 'completed') break
    if (!['interrupted', 'failed'].includes(attempt.status)) continue
    for (const action of attempt.unconfirmed ?? []) {
      rows.push({ index, attempt, action })
    }
  }
  if (!rows.length) return
  // Use exact Relay IDs, never just the number or category of pending items.
  const review = JSON.stringify([
    p.id,
    task.id,
    task.worker,
    task.status,
    attempts.at(-1)?.id,
    worker,
    owner,
    type,
    // Bind consent to the exact records selected for the next agent.
    ...(Array.isArray(evidence) && evidence.length
      ? [evidence.map((row) => [row?.kind, row?.id, row?.summary, row?.review])]
      : []),
    rows.map(({ index, attempt, action }) => [
      index,
      attempt.id,
      attempt.worker,
      attempt.turn,
      attempt.status,
      action.kind,
      action.at,
      action.event,
      action.approval,
    ]),
  ])
  return { rows, review }
}
