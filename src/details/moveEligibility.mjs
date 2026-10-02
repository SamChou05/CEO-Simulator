// Share the assignment boundary between the Reassign picker and its
// shortcut. An account wait alone never makes a move eligible.
/** @param {import('../types').Task} task */
export function comparableTask(task) {
  return (
    ['queued', 'waiting', 'interrupted', 'failed'].includes(task.status) &&
    !task.planOnly &&
    !task.proposal &&
    !task.moveCommit &&
    !task.handoff &&
    !task.delegatedWait &&
    !task.resultBrief &&
    !task.resultFilter &&
    !['handoff', 'result', 'check', 'finding'].includes(task.evidence?.kind ?? '') &&
    task.checkRuns?.at(-1)?.status !== 'running'
  )
}

/** @param {import('../types').Worker | undefined} worker
 * @returns {worker is import('../types').Worker & {missionVersion:string}} */
export function versionedAgent(worker) {
  return (
    !!worker &&
    !worker.archived &&
    !worker.threadAccountMismatch &&
    typeof worker.missionVersion === 'string' &&
    !!worker.missionVersion.trim()
  )
}
