// This transient hold is scoped to a direct delegation in one checkout.
// It never creates an Inbox action or an additional prerequisite.
/** @param {import('../types').Project} p @param {import('../types').Task} task */
export function delegatedWait(p, task) {
  const wait = task.delegatedWait
  if (!wait || task.status !== 'queued' || wait.worker === task.worker || p.paused) return
  const waiting = p.workers.filter((w) => w.id === task.worker)
  const tasks = p.tasks.filter((t) => t.id === wait.task)
  const workers = p.workers.filter((w) => w.id === wait.worker)
  const blocker = tasks[0]
  if (
    tasks.length !== 1 ||
    workers.length !== 1 ||
    waiting.length !== 1 ||
    waiting[0].archived ||
    workers[0].archived ||
    (waiting[0].cwd || p.cwd) !== (workers[0].cwd || p.cwd) ||
    ['completed', 'failed', 'cancelled', 'interrupted'].includes(blocker.status) ||
    blocker.worker !== wait.worker ||
    (blocker.parent !== task.id && task.parent !== blocker.id)
  )
    return
  return {
    text: 'Waiting for ' + workers[0].name + ' to release shared files',
    blocker,
    panel: { kind: 'task', id: blocker.id },
  }
}
