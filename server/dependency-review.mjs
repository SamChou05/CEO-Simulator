import { requireAssignmentVersion } from './assignment-version.mjs'
import { task } from './scheduling.mjs'
import { short } from './turn-context.mjs'
import { check } from './validation.mjs'

// Upstream cancellations do not change the consumer's assignment version.
// Rebuild the same review for open snapshots (including old saved issues)
// and again at resolution. Never infer task IDs from shortened titles.
export function dependencyReview(consumer, lookup) {
  const cancelled = consumer.deps
    .map(lookup)
    .filter((dep) => dep?.status === 'cancelled' && dep.parent !== consumer.id)
  if (!cancelled.length)
    return { cancelledPrerequisites: [], reason: 'Open the task to review its current prerequisites.' }
  const names = cancelled.slice(0, 3).map((dep) => '“' + short(dep.title) + '”')
  if (cancelled.length > names.length) names.push('and ' + (cancelled.length - names.length) + ' more')
  return {
    cancelledPrerequisites: cancelled.map((dep) => dep.id),
    reason:
      `“${short(consumer.title)}” requires ${names.join(', ')}. ` +
      'Edit the task to replace cancelled work, skip it, or cancel this assignment.',
  }
}

export function reviewedCancellations(p, consumer, issue, action) {
  const stale = 'The cancelled prerequisites changed. Review the current list before continuing.'
  check(consumer?.status === 'waiting' && consumer.worker === issue.worker, stale)
  requireAssignmentVersion(consumer, action)
  const review = dependencyReview(consumer, (id) => task(p, id))
  const ids = review.cancelledPrerequisites
  const expected = action.cancelledPrerequisites
  check(
    ids.length &&
      Array.isArray(expected) &&
      ids.length === expected.length &&
      ids.every((id, i) => id === expected[i]),
    stale,
  )
  return review
}
