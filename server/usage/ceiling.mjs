import { requireAssignmentVersion } from '../assignment-version.mjs'
import { check } from '../validation.mjs'
import { ledger } from './budget.mjs'

const validCeiling = (value) => Number.isSafeInteger(value) && value >= 1 && value <= 1_000_000

// Only a fresh assignment can install a ceiling without a prior budget
// review. Keep the existing meters and active runs intact until saveDraft.
export function stageTaskCeiling(draft, task, request) {
  const { turnCeiling } = request
  check(
    request.type === 'task' && !draft.demo && !task.parent && !task.planOnly,
    'Set a ceiling only on a new top-level task. Manage existing ceilings in Usage.',
  )
  check(validCeiling(turnCeiling), 'Choose a whole number of lifetime starts from 1 to 1,000,000.')
  check(
    request.worker === task.worker && draft.workers.filter((w) => w.id === task.worker).length === 1,
    'Choose the current agent by ID before setting a ceiling.',
  )
  const root = 'task:' + task.id
  const usage = draft.usage
  check(
    task.id === request.key.trim() && !usage?.roots[root] && !usage?.ceilings?.[root],
    'This task key is already in use or invalid. Review the assignment and try again.',
  )
  const revision = usage?.limitRevision ?? 0
  check(
    Number.isSafeInteger(revision) && revision >= 0 && Number.isSafeInteger(revision + 1),
    'Invalid budget revision.',
  )
  draft.usage = {
    ...ledger(draft),
    limitRevision: revision + 1,
    ceilings: { ...usage?.ceilings, [root]: turnCeiling },
  }
}

// Work on the private budget draft. Even a previously unstarted task can
// have a ceiling without creating a charge or changing renewable counters.
export function changeCeiling(p, a) {
  const { root, total, turnLimit, nextLimit } = a
  check(
    typeof root === 'string' && root.startsWith('task:') && root.slice(5).trim(),
    'Choose an existing root assignment.',
  )
  const matches = p.tasks.filter((t) => t.id === root.slice(5))
  const task = matches[0]
  check(matches.length === 1 && !task.parent, 'Choose one existing root assignment.')
  requireAssignmentVersion(task, a)
  check(
    a.expectedWorker === task.worker && typeof task.worker === 'string' && task.worker.trim(),
    'The owner changed. Review the assignment again.',
  )
  const prior = p.usage?.ceilings?.[root] ?? 0
  check(
    Number.isSafeInteger(total) &&
      total >= 0 &&
      total === (p.usage?.roots[root]?.total ?? 0) &&
      turnLimit === prior,
    'The assignment budget changed. Review its lifetime starts again.',
  )
  check(
    nextLimit === 0 || validCeiling(nextLimit),
    'Choose 1 to 1,000,000 lifetime starts, or remove the ceiling.',
  )
  check(nextLimit !== prior, 'Choose a different assignment ceiling.')
  const usage = ledger(p)
  const ceilings = { ...usage.ceilings }
  if (nextLimit) ceilings[root] = nextLimit
  else delete ceilings[root]
  if (Object.keys(ceilings).length) usage.ceilings = ceilings
  else delete usage.ceilings
  const target = '“' + (task.title || task.id).slice(0, 100) + '”'
  return nextLimit
    ? 'Set the lifetime turn ceiling for ' +
        target +
        ' to ' +
        nextLimit +
        (prior ? ' (was ' + prior + ')' : '')
    : 'Removed the lifetime turn ceiling of ' + prior + ' for ' + target
}
