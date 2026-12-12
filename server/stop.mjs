import { setCheckRequirement } from './checks/requirements.mjs'

// A queued assignment can share its worker with a different active turn.
// A null expected turn means this specific assignment was idle at review.
export function checkStopTarget(worker, task, action) {
  const run = !task || worker.run?.task === task.id ? worker.run : undefined
  if (action.expectedTurnId !== undefined && action.expectedTurnId !== (run?.turn ?? null))
    throw new Error('The active turn changed. Review the current work before stopping it.')
  if (
    (action.id !== undefined && action.id !== task?.id) ||
    (action.expectedWorker !== undefined && action.expectedWorker !== worker.id) ||
    (action.expectedStatus !== undefined && action.expectedStatus !== task?.status)
  )
    throw new Error('This assignment changed. Review its current owner and status before continuing.')
}

export function beginStop(worker, kind, move) {
  const run = worker.run
  if (!run) throw new Error('No active turn')
  if (!run.turn || run.stop || run.finishing)
    throw new Error('Wait for the current request to finish connecting')
  run.stop = kind
  run.move = move
  return run
}

export function clearStop(run) {
  delete run.stop
  delete run.move
}

// A matched interrupted event can precede the RPC response. Once finishing
// begins, checkout observation latency must not decide whether a move sticks.
// Failure and disconnect explicitly invalidate the captured intent instead.
export function rollbackStop(worker, run) {
  if (worker.run !== run || run.finishing) return false
  clearStop(run)
  return true
}

// Called immediately for inactive work, or after confirmed interruption.
// A new owner must satisfy the check in its own checkout.
export function applyTaskStop(project, task, kind, move) {
  if (!move) {
    task.status = kind === 'cancel' ? 'cancelled' : 'interrupted'
    return
  }
  if (task.requireCheck) setCheckRequirement(project, task, true)
  task.worker = move
  task.status = 'queued'
  task.allowOverlap = false
  delete task.waitReason
}
