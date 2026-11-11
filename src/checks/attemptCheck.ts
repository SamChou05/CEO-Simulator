import { completedAttempt, timestamp } from '../../server/attempt-evidence.mjs'
import { unique } from '../records'
import type { Attempt, Issue, Project, Revision, Task } from '../types'
import type { CheckRun } from './types'

const stream = (record: CheckRun['stdout']) =>
  record &&
  Number.isSafeInteger(record.bytes) &&
  record.bytes >= 0 &&
  typeof record.digest === 'string' &&
  /^[a-f0-9]{64}$/.test(record.digest)

function passedOn(
  run: CheckRun | undefined,
  attempt: Attempt,
  checkout?: Revision,
  cwd = attempt.cwd,
): run is CheckRun & { endedAt: number } {
  if (
    !checkout?.revision ||
    checkout.error ||
    checkout.dirty !== false ||
    !checkout.branch ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(checkout.revision) ||
    /^0+$/.test(checkout.revision) ||
    run?.status !== 'passed' ||
    run.code !== 0 ||
    run.signal ||
    run.reason !== undefined ||
    !run.name ||
    !run.source ||
    !run.worker ||
    run.worker !== attempt.worker ||
    !run.cwd ||
    run.cwd !== cwd ||
    run.branch !== checkout.branch ||
    run.revision !== checkout.revision ||
    !timestamp(run.startedAt) ||
    !run.endedAt ||
    !timestamp(run.endedAt) ||
    run.startedAt > run.endedAt ||
    !stream(run.stdout) ||
    !stream(run.stderr)
  )
    return false
  return true
}

// Check the exact historical record against the checkout observed at dispatch.
// Neither a later reassignment nor the outcome of a newer check changes this link.
export function attemptCheck(task: Task, attempt: Attempt) {
  if (!attempt.checkRunId || unique(task.attempts ?? [], attempt.id) !== attempt) return
  const run = unique(task.checkRuns ?? [], attempt.checkRunId)
  if (
    passedOn(run, attempt, attempt.before) &&
    !run.finalReview &&
    timestamp(attempt.startedAt) &&
    run.endedAt <= attempt.startedAt
  )
    return run
}

// Even if the same commit passed earlier, only the latest run after this
// particular review opened can count toward acceptance.
export function finalCheck(p: Project, issue: Issue, attempt?: Attempt) {
  const change =
    attempt?.provider === 'claude' && issue.claudeChange?.attempt === attempt.id
      ? issue.claudeChange
      : undefined
  const runs = issue.checkRuns
  if (!Array.isArray(runs)) return
  const run = runs.at(-1)
  if (
    !attempt ||
    !run ||
    issue.kind !== 'review' ||
    (!change && (attempt.provider ?? 'codex') !== 'codex') ||
    (issue.turn != null && issue.turn !== attempt.turn) ||
    unique(p.issues, issue.id) !== issue ||
    unique(runs, run.id) !== run ||
    run.finalReview !== issue.id ||
    run.finalAttempt !== attempt.id ||
    issue.worker !== attempt.worker ||
    !attempt.endedAt ||
    !timestamp(issue.at) ||
    attempt.endedAt > issue.at ||
    issue.at > run.startedAt
  )
    return
  if (!passedOn(run, attempt, change ? { ...change, dirty: false } : attempt.after, change?.cwd)) return
  const match = completedAttempt(p, {
    task: issue.task,
    worker: issue.worker,
    attempt: attempt.id,
    turn: attempt.turn,
  })
  if (match?.attempt !== attempt) return
  if (issue.closed) {
    const receipt = issue.acceptance
    if (
      issue.closed !== 'Accept result' ||
      receipt?.finalCheck !== run.id ||
      receipt.attempt !== attempt.id ||
      receipt.revision !== run.revision ||
      !timestamp(receipt.at) ||
      receipt.at < run.endedAt
    )
      return
  }
  return run
}
