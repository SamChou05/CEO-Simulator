import { accountId } from '../accounts/routing.mjs'
import { assignmentVersion } from '../assignment-version.mjs'
import { completedAttempt, timestamp } from '../attempt-evidence.mjs'
import { requestDigest } from '../request-digest.mjs'
import { revisionFeedback } from '../revision-input.mjs'
import { identifier, isCleanCheckout } from './identity.mjs'

// A clean checkout after discarded edits is not proof of continuity.
// Require the original start in the bounded activity window so an evicted
// file event cannot turn an unverified revision into a recoverable one.
function unchangedCheckout(p, t, prior, attempt) {
  const start = attempt.before
  if (!isCleanCheckout(start) || t.warned || t.allowOverlap || !Array.isArray(p.events)) return false
  for (const state of [prior.before, prior.after]) {
    if (!isCleanCheckout(state) || state.branch !== start.branch || state.revision !== start.revision)
      return false
  }
  // The revision's own start arrives after dispatch. Any other task
  // action since the original start can hide an edit or a move back.
  const index = p.events.findLastIndex((e) => e?.startedAttempt === prior.id)
  const original = p.events[index]
  if (original?.kind !== 'task' || original.worker !== prior.worker || original.ref !== t.id) return false
  const later = p.events.slice(0, index)
  if (later.some((e) => e?.kind === 'file' && e.worker === prior.worker)) return false
  const changes = later.filter((e) => e?.kind === 'task' && e.ref === t.id)
  if (attempt.status === 'working') return !changes.length
  return changes.length === 1 && changes[0].worker === t.worker && changes[0].startedAttempt === attempt.id
}

// Outside the current turn's checks, a resolved peer message may be
// linked only by the original Relay attempt ID, with no task reference.
function mixedHistory(p, t, prior, attempt) {
  return (
    prior.recoveryConflict ||
    prior.dismissedQuestion ||
    prior.deliveries?.length ||
    prior.deferred?.length ||
    prior.moveNote ||
    prior.moveCommit ||
    prior.delegatedReports?.length ||
    attempt.delegatedReports?.length ||
    prior.planning ||
    prior.concurrent ||
    prior.checkRunId ||
    prior.verified?.length ||
    prior.unconfirmed?.length ||
    attempt.unconfirmed?.length ||
    p.messages.some(
      (m) => m.attempt === prior.id || m.senderAttempt === prior.id || m.senderAttempt === attempt.id,
    ) ||
    Object.values(p.calls).some(
      (row) => row?.steer?.attempt === prior.id || row?.run === prior.id || row?.run === attempt.id,
    ) ||
    p.issues.some(
      (i) =>
        (i.task === t.id && i.kind !== 'review' && !(i.kind === 'interrupted' && !i.closed)) ||
        (i.worker === prior.worker &&
          i.at >= prior.startedAt &&
          (i.request != null || ['permission', 'input', 'stop'].includes(i.kind))),
    )
  )
}

// Only the first Send back of an unchanged, ordinary assignment. Bind the
// closed review at dispatch, not merely the editable continuation prefix.
export function revisionBinding(p, t, attempt) {
  const feedback = revisionFeedback(t)
  if (
    !feedback ||
    t.attempts?.length !== 2 ||
    t.attempts[1] !== attempt ||
    t.moveNote ||
    attempt.moveNote ||
    t.handoff ||
    t.evidence?.kind === 'handoff' ||
    t.mission
  )
    return
  const [prior] = t.attempts
  if (!prior?.recovery || !unchangedCheckout(p, t, prior, attempt) || mixedHistory(p, t, prior, attempt))
    return
  const [review, duplicate] = p.issues.filter((i) => i.kind === 'review' && i.task === t.id)
  const receipt = review?.revisionReceipt
  if (
    !receipt ||
    duplicate ||
    !identifier(review.id) ||
    p.issues.some((i) => i !== review && i.id === review.id) ||
    review.worker !== attempt.worker ||
    review.acceptance ||
    review.request != null ||
    review.peerQuestion ||
    review.message ||
    review.stop ||
    review.deliveries ||
    review.closed !== 'Changes requested · ' + feedback ||
    typeof review.result !== 'string' ||
    !review.result.trim() ||
    receipt.expected !== (t.expected ?? '') ||
    !identifier(receipt.turn) ||
    (review.turn != null && review.turn !== receipt.turn) ||
    !timestamp(review.at) ||
    !timestamp(receipt.at) ||
    !timestamp(attempt.startedAt) ||
    review.at < prior.endedAt ||
    receipt.at < review.at ||
    attempt.startedAt < receipt.at ||
    completedAttempt(p, { task: t.id, worker: review.worker, attempt: receipt.attempt, turn: receipt.turn })
      ?.attempt !== prior ||
    accountId(prior) !== accountId(attempt) ||
    prior.cwd !== attempt.cwd ||
    prior.recovery.revision !== undefined ||
    prior.recovery.thread !== attempt.recovery.thread ||
    prior.recovery.task !== t.id ||
    prior.recovery.version !== assignmentVersion({ ...t, continuation: undefined })
  )
    return
  const digest = requestDigest([
    p.id,
    prior.startedAt,
    prior.endedAt,
    attempt.id,
    attempt.startedAt,
    attempt.recovery.version,
    accountId(attempt),
    attempt.recovery.thread,
    attempt.cwd,
    attempt.before.branch,
    attempt.before.revision,
    review.id,
    review.at,
    review.closed,
    review.result,
    receipt,
  ])
  return {
    digest,
    previous: { turn: receipt.turn, attempt: prior.id, prompt: t.title, reply: review.result },
  }
}
