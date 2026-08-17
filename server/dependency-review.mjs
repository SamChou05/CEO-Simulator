import { requireAssignmentVersion } from './assignment-version.mjs'
import { task } from './scheduling.mjs'
import { short } from './turn-context.mjs'
import { check } from './validation.mjs'

// A chat assignment can carry a whole prompt in its title. Keep one
// short label and no other task content in a cancellation receipt.
const label = (title) => short(title.split(/[\r\n\u2028\u2029]/, 1)[0]).toWellFormed()

function cancellations(consumer, lookup) {
  return consumer.deps.map(lookup).filter((dep) => dep?.status === 'cancelled' && dep.parent !== consumer.id)
}

// Upstream cancellations do not change the consumer's assignment version.
// Rebuild the same review for open snapshots (including old saved issues)
// and again at resolution. Never infer task IDs from shortened titles.
export function dependencyReview(consumer, lookup) {
  return describe(consumer, cancellations(consumer, lookup))
}

function describe(consumer, cancelled) {
  if (!cancelled.length)
    return { cancelledPrerequisites: [], reason: 'Open the task to review its current prerequisites.' }
  const names = cancelled.slice(0, 3).map((dep) => '“' + label(dep.title) + '”')
  if (cancelled.length > names.length) names.push('and ' + (cancelled.length - names.length) + ' more')
  return {
    cancelledPrerequisites: cancelled.map((dep) => dep.id),
    reason:
      `“${label(consumer.title)}” requires ${names.join(', ')}. ` +
      'Edit the task to replace cancelled work, skip it, or cancel this assignment.',
  }
}

export function reviewedCancellations(p, consumer, issue, action) {
  const stale = 'The cancelled prerequisites changed. Review the current list before continuing.'
  check(consumer?.status === 'waiting' && consumer.worker === issue.worker, stale)
  requireAssignmentVersion(consumer, action)
  const cancelled = cancellations(consumer, (id) => task(p, id))
  const review = describe(consumer, cancelled)
  const ids = review.cancelledPrerequisites
  const expected = action.cancelledPrerequisites
  check(
    ids.length &&
      Array.isArray(expected) &&
      ids.length === expected.length &&
      ids.every((id, i) => id === expected[i]),
    stale,
  )
  // Capture types before Skip removes them from the current assignment.
  const code = new Set(consumer.codeDeps)
  return {
    ...review,
    cancellationReceipt: {
      at: Date.now(),
      task: consumer.id,
      title: label(consumer.title),
      entries: cancelled.map((dep) => ({ id: dep.id, title: label(dep.title), code: code.has(dep.id) })),
    },
  }
}
