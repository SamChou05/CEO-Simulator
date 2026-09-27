// Shared by moves, retries and the worker prompt. Editing the goal,
// queuing a retry or failing to connect on that retry cannot erase the last
// unconfirmed actions. Stop at a completed attempt, never infer side effects
// from checkout dirtiness, a worker's report or a lost connection alone.
export function unconfirmedRows(task) {
  const attempts = task?.attempts ?? []
  const rows = []
  for (let index = attempts.length - 1; index >= 0; index--) {
    const attempt = attempts[index]
    if (attempt.status === 'completed') break
    if (!['interrupted', 'failed'].includes(attempt.status)) continue
    for (const action of attempt.unconfirmed ?? []) {
      rows.push({ index, attempt, action })
    }
  }
  return rows
}

export function resumeOutcomes(p, task) {
  if (p.demo || !['failed', 'interrupted'].includes(task?.status)) return
  return outcomes(p, task, ['resume'])
}

export function moveOutcomes(p, task, worker, owner, type, evidence = []) {
  if (p.demo || !task || task.planOnly || worker === task.worker) return
  const scope = [worker, owner, type]
  // Bind consent to the exact records selected for the next agent.
  if (Array.isArray(evidence) && evidence.length)
    scope.push(evidence.map((row) => [row?.kind, row?.id, row?.summary, row?.review]))
  return outcomes(p, task, scope)
}

function outcomes(p, task, scope) {
  const rows = unconfirmedRows(task)
  if (!rows.length) return
  // Use exact Relay IDs, never just the number or category of pending items.
  const review = JSON.stringify([
    p.id,
    task.id,
    task.worker,
    task.status,
    task.attempts.at(-1)?.id,
    ...scope,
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
