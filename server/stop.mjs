import { isDeepStrictEqual } from 'node:util'
import { accountChangedNotice, workerAccount } from './worker-profiles.mjs'
import { hasRecoveryDecision } from './accounts/routing.mjs'
import { queueAccountMismatch } from './accounts/handles.mjs'
import { briefReceipt } from './project-brief.mjs'
import { unsentQuestion } from './message-source.mjs'
import { setCheckRequirement } from './checks/requirements.mjs'
import { missionVersion } from './missions/authority.mjs'
import { moveOutcomes } from './move-outcomes.mjs'
import { reviewedMoveNote } from './move-note.mjs'
import { requireAssignmentVersion } from './assignment-version.mjs'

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

// A reviewed move is addressed by exact worker ID. A matching display name
// cannot stand in for a vanished agent, even if it has the same settings.
export function moveIssue(c, p, id, expectedOwner) {
  const matches = p.workers.filter((w) => w.id === id)
  const [target] = matches
  if (matches.length !== 1 || target.archived || c.archiving.has(target))
    return 'The destination is unavailable. Choose an active thread to reassign.'
  if (expectedOwner !== undefined && expectedOwner !== missionVersion(p, target, c.modelCatalog()))
    return 'The destination agent changed. Review its account and checkout before reassigning.'
  // An offline account can reconnect. A conflicting binding cannot safely
  // receive this assignment, even if the reviewed settings still match.
  if (queueAccountMismatch(c.client, target))
    return 'The destination thread does not match its account. Choose another agent.'
  if (!p.demo && c.transport(target).accountChanged) return accountChangedNotice
}

export function isReviewedMove(action) {
  return action.expectedOwner !== undefined && (action.type === 'reassign' || action.type === 'editTask')
}

// A move preview contains only the current version and ordered decision
// references. Compare the complete JSON shape, including any extra fields.
function matchesMoveBrief(p, receipt) {
  const current = briefReceipt(p)
  return (
    Number.isSafeInteger(current.revision) && current.revision >= 1 && isDeepStrictEqual(receipt, current)
  )
}

const briefChanged =
  'Shared context changed. Review the latest brief and decisions before moving this assignment.'

export function checkMoveBrief(p, receipt, reason = briefChanged) {
  if (!matchesMoveBrief(p, receipt)) throw new Error(reason)
}

// A second interruption cause (e.g. a changed destination) does not
// supersede the brief that the original move was reviewed against.
export function needsMoveBriefReview(p, run) {
  return !!run.move && run.moveBrief !== undefined && !matchesMoveBrief(p, run.moveBrief)
}

export function checkReviewedMove(c, p, action) {
  // The stop recovery path runs this again after its asynchronous probe.
  if (action.type !== 'reassign' && action.type !== 'editTask') return
  const task = p.tasks.find((t) => t.id === action.id)
  if (Object.hasOwn(action, 'expectedMoveBrief')) {
    if (!task || !action.expectedOwner || !action.worker || task.worker === action.worker)
      throw new Error('Choose a different destination agent and review the assignment before moving it.')
    requireAssignmentVersion(task, action)
    checkMoveBrief(p, action.expectedMoveBrief)
  } else if (
    task &&
    action.worker &&
    action.worker !== task.worker &&
    p.issues.some(
      (i) => !i.closed && i.task === task.id && i.worker === task.worker && i.stop?.reviewBrief === true,
    ) &&
    c.pick(p, action.worker).id !== task.worker
  ) {
    // The original move was held for drift. Changing the destination or
    // using the edit form cannot turn that required review back into an opt-in.
    throw new Error(briefChanged)
  }
  const outcomes = moveOutcomes(
    p,
    task,
    action.worker,
    action.expectedOwner,
    action.type,
    action.moveNote?.evidence,
  )
  if (outcomes || action.reviewedOutcomes !== undefined) {
    if (!outcomes || !action.expectedOwner || action.reviewedOutcomes !== outcomes.review)
      throw new Error('Review unconfirmed actions on the current assignment before moving it.')
    requireAssignmentVersion(task, action)
  }
  if (action.moveNote !== undefined) {
    reviewedMoveNote(p, task, action)
    requireAssignmentVersion(task, action)
  }
  let destination = action.worker
  if (!isReviewedMove(action)) {
    // Older callers can address a worker by display name. Apply the same
    // routing check to the resolved recipient, never to the outgoing owner.
    if (!task || !destination || destination === task.worker) return
    destination = c.pick(p, destination).id
    if (destination === task.worker) return
  }
  const reason = moveIssue(c, p, destination, action.expectedOwner)
  if (reason) throw new Error(reason)
  if (destination !== task?.worker && hasRecoveryDecision(p, task))
    workerAccount(
      c,
      p.workers.find((w) => w.id === destination),
    )
}

export function beginStop(worker, kind, move) {
  const run = worker.run
  if (!run) throw new Error('No active turn')
  if (!run.turn || run.stop || run.finishing)
    throw new Error('Wait for the current request to finish connecting')
  run.stop = kind
  if (move) {
    run.move = move.id
    if (move.owner !== undefined) run.moveOwner = move.owner
    if (move.replyDismissal !== undefined) run.moveReplyDismissal = move.replyDismissal
    if (move.brief !== undefined) run.moveBrief = structuredClone(move.brief)
  }
  return run
}

export function clearStop(run) {
  delete run.stop
  delete run.move
  delete run.moveOwner
  delete run.moveReplyDismissal
  delete run.moveBrief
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
  if (move || kind === 'cancel') {
    delete task.moveNote
    delete task.resultFilter
    delete task.resultBrief
  }
  if (!move) {
    task.status = kind === 'cancel' ? 'cancelled' : 'interrupted'
    return
  }
  if (task.requireCheck) setCheckRequirement(project, task, true)
  if (task.completionUpdate?.mode === 'once') task.completionUpdate = { mode: 'off' }
  task.worker = move
  if (task.delegationOrigin) task.delegationOrigin = { ...task.delegationOrigin, reassigned: true }
  task.status = 'queued'
  task.allowOverlap = false
  delete task.waitReason
}

// An interrupt acknowledgement is not proof of the final turn status.
// Preserve the request for review, never apply it after losing the turn.
export function stopRecovery(p, w, run, reason) {
  const request = run.stop ? run : run.failedMove
  const reviewBrief = request && needsMoveBriefReview(p, request)
  if (!run.stop && !reviewBrief) return { reason }
  const { move } = request
  const destination = move && p.workers.find((worker) => worker.id === move)
  const label = move
    ? 'reassignment to ' + (destination?.name || move)
    : run.stop === 'cancel'
      ? 'cancellation'
      : 'interruption'
  const questions = p.messages
    .filter((m) => unsentQuestion(p, m) && m.from === w.id && m.task === run.task)
    .map((m) => m.id)
  let notice = 'Relay did not finalize your requested ' + label + '.'
  if (questions.length)
    notice += ' Resume to release queued questions from this task, or Dismiss to retire them.'
  return {
    reason: notice + ' ' + reason,
    stop: {
      kind: move ? 'reassign' : run.stop,
      move,
      questions,
      ...(reviewBrief && { reviewBrief: true }),
    },
  }
}

export function heldByStop(p, m) {
  if (!unsentQuestion(p, m)) return false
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
      !unsentQuestion(p, m) ||
      !issue.stop.questions.includes(m.id)
    )
      continue
    m.dismissed = true
    m.dismissReason = 'The sender’s interruption was dismissed before this question was delivered.'
  }
}
