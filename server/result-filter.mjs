import { identifier } from './attempt-evidence.mjs'
import { validDeferredSelection } from './deferred-messages.mjs'

// A receiving project can validate its own copy even if the source project
// has been closed. Check the pending owner or the receiving attempt separately.
/**
 * @param {import('../src/types').Task} task
 * @param {import('../src/types').ResultFilter | undefined} filter
 */
export function validResultFilter(task, filter) {
  const h = task?.handoff
  if (
    !h ||
    !filter ||
    task.planOnly ||
    task.evidence?.kind !== 'result' ||
    task.evidence.edited !== false ||
    !identifier(h.source?.project) ||
    !identifier(h.source.task) ||
    !identifier(h.source.attempt) ||
    !identifier(h.to) ||
    h.to !== filter.worker ||
    !identifier(h.intent) ||
    h.intent !== filter.intent ||
    Object.keys(filter).length !== 3
  )
    return false
  return Object.hasOwn(filter, 'skipDeferred')
    ? filter.skipDeferred === true && filter.onlyDeferred === undefined
    : validDeferredSelection(filter.onlyDeferred)
}
