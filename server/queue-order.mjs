import { assignmentVersion } from './assignment-version.mjs'
import { owner, task } from './scheduling.mjs'
import { check } from './validation.mjs'

function currentQueue(queue, expected) {
  return (
    Array.isArray(expected) &&
    queue.length === expected.length &&
    queue.every((row, i) => {
      const entry = expected[i]
      return (
        Array.isArray(entry) &&
        entry.length === 2 &&
        entry[0] === row.id &&
        entry[1] === assignmentVersion(row)
      )
    })
  )
}

// Positions are one-based and apply only to ready tasks for one agent.
// Dependencies, running work and other agents keep their slots in p.tasks.
export function moveQueued(p, action) {
  const selected = task(p, action.id)
  check(selected.status === 'queued', 'Only ready tasks can move in the queue.')
  check(selected.worker === action.worker, 'This assignment has changed owners. Refresh the queue.')
  const worker = owner(p, selected.worker)
  check(!worker.archived, 'Restore this agent before changing the queue.')
  const ready = (row) => row.worker === worker.id && row.status === 'queued'
  const queue = p.tasks.filter(ready)
  // A checkout check can reserve a task without changing its status yet.
  check(
    !queue.some((row) => row.id === worker.run?.task),
    'Wait for the current start to finish before reordering.',
  )
  // Older clients can only move an item to the front, never to an index
  // derived from a different view of the queue.
  const legacy = action.type === 'prioritize'
  if (!legacy || action.expectedQueue !== undefined)
    check(
      currentQueue(queue, action.expectedQueue),
      'This queue changed. Review the latest order and try again.',
    )
  const position = legacy ? 1 : action.position
  check(
    Number.isSafeInteger(position) && position >= 1 && position <= queue.length,
    'Choose a valid queue position.',
  )
  const from = queue.indexOf(selected)
  if (from === position - 1) return
  queue.splice(from, 1)
  queue.splice(position - 1, 0, selected)
  let next = 0
  p.tasks = p.tasks.map((row) => (ready(row) ? queue[next++] : row))
  return { selected, position }
}
