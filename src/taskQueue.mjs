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
