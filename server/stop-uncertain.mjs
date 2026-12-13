import { id } from './store.mjs'
import { check } from './validation.mjs'
import { checkout } from './turn-context.mjs'
import { task, waitForChildren } from './scheduling.mjs'
import { readRecovery, readStopState, stopBinding } from './recovery/index.mjs'
import { assignmentVersion } from './assignment-version.mjs'
import { checkReviewedMove } from './stop.mjs'

function notice(run, update = '') {
  return (
    update +
    'The original turn may still be running. Retry sends only the interrupt. ' +
    'Detach for review releases the local slot and file ownership without stopping Codex. ' +
    'Verify that the remote turn is no longer working first. This thread stays blocked for review.' +
    (run.move ? ' Reassignment requires another decision.' : '')
  )
}

// The interrupt may already have reached Codex. Keep the exact run, file
// ownership and authority guards live until a terminal event or human review.
export function openStopReview(c, p, w, run) {
  const issue = {
    id: id(),
    kind: 'stop',
    at: Date.now(),
    worker: w.id,
    task: run.task,
    message: run.delivery,
    turn: run.turn,
    title: 'Codex did not confirm the stop',
    reason: notice(run),
  }
  run.stopIssue = issue.id
  p.issues.unshift(issue)
  c.log(p, w.id, 'issue', issue.title, issue.id, issue.reason)
}

export function closeStopReview(p, run, outcome) {
  if (!run.stopIssue) return false
  const issue = p.issues.find((i) => i.id === run.stopIssue && i.kind === 'stop')
  if (issue && !issue.closed) issue.closed = outcome
  return true
}

export async function resolveStopReview(c, p, w, issue, a) {
  const run = w.run
  const threadId = w.codex
  const cwd = checkout(p, w)
  const current = () =>
    w.run === run &&
    run?.stop &&
    !run.finishing &&
    !issue.closed &&
    run.stopIssue === issue.id &&
    run.task === issue.task &&
    run.turn === issue.turn &&
    a.expectedTurnId === run.turn &&
    threadId === w.codex &&
    cwd === checkout(p, w)
  check(current(), 'This stop request is no longer current. Review the latest turn.')
  const retry = a.answer === 'Retry interrupt'
  check(retry || a.answer === 'Detach for review', 'Choose how to handle the unconfirmed stop.')
  check(!run.checkingStop, 'A stop check is already in progress.')
  // A different tab may have checked the same issue and turn since the
  // user opened the confirmation. Even identical outcomes supersede it.
  const revision = issue.stopRevision ?? 0
  check(
    (a.expectedStopRevision ?? 0) === revision,
    'The stop review changed. Reload Relay and review the current turn.',
  )
  issue.stopRevision = revision + 1
  const refuse = (reason) => {
    issue.reason = notice(run, reason + ' ')
    throw new Error(reason)
  }
  run.checkingStop = true
  c.save(p)
  try {
    const state = await readStopState(c.transport(w), { threadId, turnId: run.turn, cwd }, () => {
      if (current() && !run.stopActive) {
        run.stopActive = true
        c.save(p)
      }
    })
    check(current(), 'The turn changed during the check. Review the latest activity.')
    const ended = terminal(state)
    if (ended) delete run.stopActive
    if (!retry || ended) {
      if (state === 'active' || state === 'busy')
        refuse('Codex still reports an active thread. Retry the interrupt or stop it in Codex.')
      if (state === 'completed' && run.task) waitForChildren(p, task(p, run.task))
      const reason = ended
        ? 'Codex recorded this turn as ' + state + '. Review its changes before repeating any work.'
        : 'Detached for review. The original turn may still be active. Verify it has stopped before releasing this thread.'
      c.fail(p, w, reason, 'interrupted')
      return
    }
    if (state === 'changed') refuse('The thread or checkout changed. Inspect it in Codex before detaching.')
    if (state !== 'active')
      refuse('Could not verify the active turn. No retry was sent. Inspect the thread in Codex.')
    // A rejection of this retry cannot settle the first request. Nor can
    // acceptance prove the turn ended. Keep the review open in either case.
    try {
      await c.client.rpc('turn/interrupt', { threadId, turnId: run.turn })
    } catch (err) {
      if (!current()) return
      refuse(
        err?.code === 'CODEX_RPC_TIMEOUT'
          ? 'Codex did not confirm the retry.'
          : 'Codex rejected the retry. The original request remains unconfirmed.',
      )
    }
    if (current()) {
      issue.reason = notice(run, 'Codex acknowledged the retry. Waiting for the turn to end. ')
      c.log(p, w.id, 'task', 'Retried interrupt. Waiting for the turn to end.', run.task)
    }
  } finally {
    delete run.checkingStop
    if (w.run === run) c.save(p)
  }
}

const terminal = (state) => ['completed', 'failed', 'interrupted'].includes(state)
const checking = new WeakMap()
const stale = 'This stop recovery changed. Review the latest turn in the inbox.'
const busy =
  'Codex reported an active thread. Wait for the turn to end and check again before releasing work.'

// Persist the original identities with the hold. Legacy holds still have
// their last attempt, but cannot supply a caller-selected thread or turn.
export function bindStopReview(review, w, run) {
  Object.assign(review.stop, { attempt: run.key, turn: run.turn, thread: w.codex })
  if (run.stopActive && !run.finishing) review.stop.active = true
  review.reason +=
    ' If Codex history is unavailable, verify the turn has stopped before choosing Resume or Dismiss. Either can start queued work.'
}

function noteActive(c, p, issue) {
  const probe = checking.get(issue)
  if (probe) probe.active = true
  if (issue.stop.active) return
  issue.stop.active = true
  c.save(p)
}

// A check requested from any tab can observe activity while another tab
// is trying to release work. Remember only this safety bit, never RPC data.
export function inspectRecovery(c, p, a) {
  return readRecovery(
    c.transport(p.workers.find((w) => w.id === a.worker)),
    p,
    a,
    ({ worker, record, attempt, threadId }) => {
      if (worker.run || worker.codex !== threadId || record.attempts?.at(-1) !== attempt) return
      const issue = p.issues.find(
        (i) =>
          !i.closed &&
          i.stop &&
          i.worker === worker.id &&
          (a.task ? i.task === record.id : !i.task && i.message === record.id),
      )
      if (issue && (!issue.stop.attempt || issue.stop.attempt === attempt.id)) noteActive(c, p, issue)
    },
    c,
  )
}

// Revalidate just before committing. No task edits, question retirement or
// scheduler wakeups are allowed between the lookup and this decision.
export async function releaseStop(c, p, issue, action, commit, prepare) {
  check(!checking.has(issue), 'A stop recovery check is already in progress.')
  const stop = issue.stop
  const before = stopBinding(p, issue)
  const connection = c.connectionFor(before.worker)
  const version = issue.task && assignmentVersion(before.record)
  const status = before.record.status
  const current = () => {
    if (
      c.connectionFor(before.worker) !== connection ||
      !c.projects.includes(p) ||
      !p.issues.includes(issue) ||
      issue.closed ||
      issue.stop !== stop
    )
      return false
    const after = stopBinding(p, issue)
    return (
      after.worker === before.worker &&
      after.record === before.record &&
      after.attempt === before.attempt &&
      after.turnId === before.turnId &&
      after.threadId === before.threadId &&
      after.cwd === before.cwd &&
      status === after.record.status &&
      (!issue.task || assignmentVersion(after.record) === version)
    )
  }
  const probe = { active: false }
  checking.set(issue, probe)
  try {
    const state = await readStopState(c.transport(before.worker), before, () => {
      if (current()) noteActive(c, p, issue)
    })
    // Keep the stop probe active while a reviewed Git prerequisite is
    // revalidated. An active-turn notification must still veto the move.
    const prepared = prepare && terminal(state) ? await prepare() : undefined
    check(current(), stale)
    check(state !== 'changed', 'The thread or checkout changed. Inspect the original turn in Codex.')
    check(!probe.active && state !== 'active' && state !== 'busy', busy)
    check(!stop.active || terminal(state), busy)
    if (!terminal(state)) {
      check(
        action.type === 'resume' ||
          (action.type === 'resolve' && ['Resume', 'Dismiss'].includes(action.answer)),
        'Codex history is unavailable. Verify the turn has stopped, then choose Resume or Dismiss in the inbox. Either can start queued work.',
      )
    }
    // The destination can change during the read. Preserve the original
    // review until the newly selected recipient has also been checked.
    checkReviewedMove(c, p, action)
    // The activity hold belongs to the saved issue. A rejected review or
    // failed queue write must leave it in place even if this lookup succeeded.
    if (!stop.active) return commit(prepared)
    delete stop.active
    try {
      return await commit(prepared)
    } catch (error) {
      if (!issue.closed) stop.active = true
      throw error
    }
  } finally {
    checking.delete(issue)
  }
}
