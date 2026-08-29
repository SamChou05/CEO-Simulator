import type { Issue, Project, Task } from '../types'
import type { ReproCheck } from './repro'
import { recordedRun, resolveRetest, taskReceiptState, unique, type TaskReceipt } from './taskReceipt'

type Status = 'due' | 'pass' | 'fail' | 'unverified' | 'earlier'

export type LinkedRetest = {
  check: ReproCheck
  status: Status
  target: TaskReceipt | null
  conflict?: string
}

// Derive both the visible status and the confirmation target from the same
// snapshot. Never promote a failed observation to "due" until the target changes.
export function linkedRetest(p: Project, task: Task, check: ReproCheck, issue?: Issue): LinkedRetest {
  if (check.taskId !== task.id) return { check, status: 'earlier', target: null }
  const { receipt, conflict } = resolveRetest(p, check) ?? {}
  if (!receipt || (issue && (receipt.review?.id !== issue.id || receipt.review.at !== issue.at)))
    return { check, status: 'unverified', conflict, target: null }
  const result = check.result
  const matches = result && taskReceiptState(p, check, result.receipt) === 'current'
  return { check, status: matches ? result.status : 'due', target: receipt }
}

// A held Space or pointer press must not activate a replacement action.
export function actionKey({ check, status, target }: LinkedRetest) {
  return JSON.stringify([check.id, check.taskId, check.editVersion, status, target])
}

export function retestSummary(task: Task, links: LinkedRetest[]) {
  const direct = links.filter((row) => row.status !== 'earlier')
  if (!direct.length) return
  const unavailable = direct.find((row) => !row.target)
  if (unavailable || !task.attempts?.length)
    return unavailable?.conflict ? 'Checkout mismatch' : 'No verified current attempt'
  const attempt = 'Attempt ' + task.attempts.length
  const counts = { due: 0, failed: 0, passed: 0 }
  for (const { status } of direct) {
    if (status === 'due') counts.due++
    if (status === 'fail') counts.failed++
    if (status === 'pass') counts.passed++
  }
  if (direct.length === 1)
    return attempt + ' · Manual retest ' + (counts.due ? 'due' : counts.failed ? 'failed' : 'passed')
  const totals = Object.entries(counts)
    .filter(([, n]) => n)
    .map(([label, n]) => n + ' ' + label)
  return [attempt, 'Manual retests', ...totals].join(' · ')
}

export function verdict(p: Project, task: Task, { check, status, conflict }: LinkedRetest) {
  const { result } = check
  if (status === 'earlier') {
    const run = recordedRun(p, check)
    return result && run?.task === task.id
      ? 'Earlier feedback · Manual ' + result.status + ' · Turn ' + run.turn
      : 'Earlier feedback task'
  }
  if (status === 'unverified') {
    const prior = result ? (result.receipt ? 'Prior manual ' : 'Manual ') + result.status : 'Not retested'
    return prior + (conflict ? ' · Checkout mismatch' : ' · No verified current run')
  }
  if (status !== 'due') return 'Manual ' + status + ' · Latest run'
  if (!result) return 'Manual retest due'
  const previous = earlierAttempt(p, task, check)
  const label = previous ? ' (attempt ' + previous + ')' : ''
  return 'Retest due · Prior manual ' + result.status + label
}

export function earlierAttempt(p: Project, task: Task, check: ReproCheck) {
  const run = recordedRun(p, check)
  const attempts = task.attempts ?? []
  const previous = run?.task === task.id ? unique(attempts, run.attempt) : undefined
  const index =
    previous && previous.turn === run?.turn && previous.worker === run?.worker
      ? attempts.indexOf(previous)
      : -1
  if (index >= 0 && index < attempts.length - 1) return index + 1
}
