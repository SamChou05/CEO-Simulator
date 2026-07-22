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

// An interrupt acknowledgement is not proof of the final turn status.
// Preserve the request for review, never apply it after losing the turn.
const unsentQuestion = (m) =>
  m.task && m.kind === 'question' && m.state === 'sent' && !m.dismissed && !m.failed && !m.attempt

export function stopRecovery(p, w, run, reason) {
  if (!run.stop) return { reason }
  const destination = run.move && p.workers.find((worker) => worker.id === run.move)
  const label = run.move
    ? 'reassignment to ' + (destination?.name || run.move)
    : run.stop === 'cancel'
      ? 'cancellation'
      : 'interruption'
  const questions = p.messages
    .filter((m) => unsentQuestion(m) && m.from === w.id && m.task === run.task)
    .map((m) => m.id)
  let notice = 'Relay did not finalize your requested ' + label + '.'
  if (questions.length)
    notice += ' Resume to release queued questions from this task, or Dismiss to retire them.'
  return {
    reason: notice + ' ' + reason,
    stop: { kind: run.move ? 'reassign' : run.stop, move: run.move, questions },
  }
}

export function heldByStop(p, m) {
  if (!unsentQuestion(m)) return false
  const run = p.workers.find((w) => w.id === m.from)?.run
  if (run?.stop && run.task === m.task) return true
  return p.issues?.some(
    (i) => !i.closed && i.task === m.task && i.worker === m.from && i.stop?.questions?.includes(m.id),
  )
}

// Received questions and uncertain attempts have separate evidence and
// decisions. Dismissing a stop cannot invalidate those on another worker.
export function dismissStoppedQuestions(p, issue) {
  if (!issue.stop?.questions?.length) return
  for (const m of p.messages) {
    if (
      m.from !== issue.worker ||
      m.task !== issue.task ||
      !unsentQuestion(m) ||
      !issue.stop.questions.includes(m.id)
    )
      continue
    m.dismissed = true
    m.dismissReason = 'The sender’s interruption was dismissed before this question was delivered.'
  }
}
