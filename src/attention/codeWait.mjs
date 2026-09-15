/** @typedef {import('../types').Task} Task */
/** @typedef {import('../types').Project} Project */

// A pin survives while Relay verifies the checkout. Only an explicit wait
// after all task dependencies have cleared is a code intervention.
/** @param {Project} p @param {Task | undefined} task @param {Map<string,Task>} [tasks] */
export function waitingForCode(p, task, tasks) {
  if (task?.status !== 'waiting' || !task.waitReason) return false
  const code = task.codeDeps ?? []
  if (!code.length && !task.moveCommit) return false
  if (
    task.moveCommit &&
    (task.moveCommit.worker !== task.worker || task.checkRuns?.at(-1)?.status === 'running')
  )
    return false
  return (
    code.every((id) => task.deps.includes(id)) &&
    task.deps.every((id) => {
      const dep = tasks ? tasks.get(id) : p.tasks.find((item) => item.id === id)
      return (
        dep?.status === 'completed' ||
        (dep?.status === 'cancelled' && dep.parent === task.id && !code.includes(id))
      )
    })
  )
}

/** @param {Project} p @param {Task} task @param {Map<string,Task>} [tasks] */
export function prerequisiteReview(p, task, tasks) {
  if (task.status !== 'waiting') return
  // A cancelled child supplies its report, but no checkout recheck can
  // produce the required code. Repair the lead's assignment instead.
  if (task.checkRuns?.at(-1)?.status !== 'running') {
    for (const id of task.codeDeps ?? []) {
      const child = tasks ? tasks.get(id) : p.tasks.find((item) => item.id === id)
      if (child?.status !== 'cancelled' || child.parent !== task.id) continue
      /** @type {import('../types').Panel} */
      const panel = { kind: 'task', id: task.id, tab: 'edit' }
      return {
        action: 'Edit prerequisites',
        hint: 'Cancelled subtask cannot provide code · ' + child.title,
        panel,
      }
    }
  }
  if (!task.waitReason) return
  // Keep a generic review for legacy waits or a pin no longer tied to this owner.
  if (!task.moveCommit || task.moveCommit.worker !== task.worker)
    return { action: 'Review prerequisites', hint: task.waitReason }
  if (!waitingForCode(p, task, tasks)) return
  const worker = p.workers.find((w) => w.id === task.worker)
  const duplicate = worker && p.workers.some((w) => w.id !== worker.id && w.name === worker.name)
  const owner = worker ? worker.name + (duplicate ? ' (' + worker.id + ')' : '') : 'Unavailable agent'
  const label = task.codeDeps?.length ? 'Reassignment commit and code prerequisites' : 'Reassignment commit'
  return {
    owner,
    label,
    hint: owner + ' · ' + label + ' · ' + task.waitReason,
    action: 'Open task to inspect or recheck code',
  }
}
