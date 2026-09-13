import { requireAssignmentVersion } from './assignment-version.mjs'
import { identifier } from './attempt-evidence.mjs'
import { compareCheckouts } from './move-checkout-git.mjs'
import { canCompareCheckouts, checkoutObservation } from './move-source.mjs'
import { moveIssue } from './stop.mjs'
import { check } from './validation.mjs'

const selection = [
  'task',
  'attempt',
  'worker',
  'expectedWorker',
  'expectedOwner',
  'expectedAssignmentVersion',
]
const allowed = new Set(['key', 'type', 'project', ...selection])
const stale = 'The assignment, attempt or checkout changed. Review the move again.'
let active = 0

function one(rows, id) {
  const matches = rows.filter((row) => row.id === id)
  check(matches.length === 1, stale)
  return matches[0]
}

function scope(c, p, request) {
  check(!p.demo && p.cwd && one(c.projects, request.project) === p, stale)
  const task = one(p.tasks, request.task)
  const from = one(p.workers, request.expectedWorker)
  const to = one(p.workers, request.worker)
  requireAssignmentVersion(task, request)
  const reason = moveIssue(c, p, to.id, request.expectedOwner)
  if (reason) throw new Error(reason)
  check(!c.archiving.has(from) && canCompareCheckouts(p, task, from, to), stale)
  const attempt = task.attempts.at(-1)
  const source = from.cwd || p.cwd
  const target = to.cwd || p.cwd
  // Stored history is evidence only. Resolve both paths from live workers.
  check(attempt.id === request.attempt, stale)
  return { root: p.cwd, source, target, status: task.status, recorded: checkoutObservation(attempt.after) }
}

export async function readMoveCheckout(c, p, action) {
  check(
    action.type === 'readMoveCheckout' &&
      Object.keys(action).every((key) => allowed.has(key)) &&
      selection.every((key) => identifier(action[key])),
    'Choose the assignment, original attempt and receiving agent in Reassign.',
  )
  check(active < 3, 'Other checkout comparisons are running. Try again in a moment.')
  const { key, type, project, ...selected } = action
  const request = { project, ...selected }
  const before = scope(c, p, request)
  const { root, source, target, recorded } = before
  active++
  try {
    const result = await compareCheckouts(root, source, target, recorded, [request, before])
    check(JSON.stringify(scope(c, p, request)) === JSON.stringify(before), stale)
    return { ...selected, observedAt: Date.now(), ...(recorded && { recorded }), ...result }
  } finally {
    active--
  }
}

// Rebuild the options using live worker paths. The caller selects a digest,
// never a path, base, file list or arbitrary revision for Git to inspect.
export async function reviewedMoveCommit(c, p, action) {
  const {
    moveCommit: choice,
    project,
    id: task,
    worker,
    expectedWorker,
    expectedOwner,
    expectedAssignmentVersion,
  } = action
  check(
    choice &&
      Object.keys(choice).length === 3 &&
      identifier(choice.attempt) &&
      identifier(choice.revision) &&
      identifier(choice.binding) &&
      action.expectedTurnId === null &&
      ['interrupted', 'failed'].includes(action.expectedStatus),
    'Choose a missing commit from the checkout comparison.',
  )
  const { attempt, revision, binding } = choice
  const review = await readMoveCheckout(c, p, {
    type: 'readMoveCheckout',
    project,
    task,
    attempt,
    worker,
    expectedWorker,
    expectedOwner,
    expectedAssignmentVersion,
  })
  const option = review.requirements?.find((row) => row.revision === revision && row.binding === binding)
  check(option, 'The reviewed commit or checkout changed. Compare checkouts again.')
  return {
    worker,
    attempt,
    revision,
    branch: review.target.branch,
    identity: review.targetIdentity,
    base: option.base,
    files: option.files,
    count: option.count,
  }
}
