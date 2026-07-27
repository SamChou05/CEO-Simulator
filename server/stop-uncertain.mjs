import { id } from './store.mjs'
import { check } from './validation.mjs'
import { checkout } from './turn-context.mjs'
import { task, waitForChildren } from './scheduling.mjs'
import { readStopState } from './recovery/index.mjs'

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
    const state = await readStopState(c.client, { threadId, turnId: run.turn, cwd })
    check(current(), 'The turn changed during the check. Review the latest activity.')
    const ended = ['completed', 'failed', 'interrupted'].includes(state)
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
