import { unique } from '../records'
import type { Attempt, Task } from '../types'
import type { CheckRun } from './types'

const timestamp = (at?: number): at is number =>
  typeof at === 'number' && Number.isSafeInteger(at) && at > 0 && at <= 8.64e15

const stream = (record: CheckRun['stdout']) =>
  record &&
  Number.isSafeInteger(record.bytes) &&
  record.bytes >= 0 &&
  typeof record.digest === 'string' &&
  /^[a-f0-9]{64}$/.test(record.digest)

// Check the exact historical record against the checkout observed at dispatch.
// Neither a later reassignment nor the outcome of a newer check changes this link.
export function attemptCheck(task: Task, attempt: Attempt) {
  const before = attempt.before
  if (
    !attempt.checkRunId ||
    !Array.isArray(task.attempts) ||
    unique(task.attempts, attempt.id) !== attempt ||
    !Array.isArray(task.checkRuns) ||
    !before?.revision ||
    before.error ||
    before.dirty !== false ||
    !before.branch ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(before.revision) ||
    /^0+$/.test(before.revision)
  )
    return
  const run = unique(task.checkRuns, attempt.checkRunId)
  if (
    run?.status !== 'passed' ||
    run.code !== 0 ||
    run.signal ||
    run.reason !== undefined ||
    !run.name ||
    !run.source ||
    !run.worker ||
    run.worker !== attempt.worker ||
    !run.cwd ||
    run.cwd !== attempt.cwd ||
    run.branch !== before.branch ||
    run.revision !== before.revision ||
    !timestamp(run.startedAt) ||
    !timestamp(run.endedAt) ||
    !timestamp(attempt.startedAt) ||
    run.startedAt > run.endedAt ||
    run.endedAt > attempt.startedAt ||
    !stream(run.stdout) ||
    !stream(run.stderr)
  )
    return
  return run
}
