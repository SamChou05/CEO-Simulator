import { identifier } from '../server/attempt-evidence.mjs'

// Constant-time check for Overview and Task details. The open task panel
// also verifies the projected queue contents before enabling the action.
/**
 * @param {import('./types').Project} p
 * @param {import('./types').Worker} worker
 * @param {import('./types').Task} task
 */
export function taskQueueReview(p, worker, task) {
  const version = task.resumeQueueVersion
  if (
    !p.demo &&
    !p.activityStale &&
    !p.storageHold &&
    worker.queuePaused === true &&
    worker.resumeQueue &&
    !worker.archived &&
    !worker.threadAccountMismatch &&
    !worker.effortHold &&
    !worker.run &&
    task.worker === worker.id &&
    (task.status === 'queued' || task.status === 'waiting') &&
    typeof version === 'string' &&
    /^[a-f0-9]{64}$/i.test(version)
  )
    return version
}

/** @typedef {import('./types').Task} Task */

// Match TaskPanel before filtering claimed rows or sorting by urgency.
// Waiting tasks have no queue position, so distinguish those by identity.
/** @param {Task[]} tasks @returns {Map<Task,string>} */
export function queueHints(tasks) {
  const totals = new Map()
  const groups = new Map()
  for (const task of tasks) {
    const { worker, title, status } = task
    if (status !== 'queued' && status !== 'waiting') continue
    const key = JSON.stringify([worker, title])
    const group = groups.get(key) ?? { queued: [], waiting: [] }
    groups.set(key, group)
    if (status === 'queued') {
      const position = (totals.get(worker) ?? 0) + 1
      totals.set(worker, position)
      group.queued.push({ task, position })
    } else group.waiting.push(task)
  }

  const hints = new Map()
  for (const { queued, waiting } of groups.values()) {
    if (queued.length > 1) {
      for (const { task, position } of queued)
        hints.set(task, `Queue position ${position} of ${totals.get(task.worker)}`)
    }
    if (waiting.length > 1 && waiting.every((task) => identifier(task.id))) {
      const short = new Set(waiting.map((task) => task.id.slice(0, 8))).size === waiting.length
      for (const task of waiting) hints.set(task, `Waiting #${short ? task.id.slice(0, 8) : task.id}`)
    } else if (waiting.length === 1 && queued.length) {
      hints.set(waiting[0], 'Waiting')
    }
  }
  return hints
}
