import { identifier } from './attempt-evidence.mjs'
import { reviewedQueue } from './deferred-context.mjs'
import { brief, briefReceipt } from './project-brief.mjs'

/** @typedef {import('../src/types').Project} Project */
/** @typedef {import('../src/types').Worker} Worker */
/** @typedef {{revision:number, decisions:import('../src/types').DecisionRef[]}} Receipt */

const version = (n) => Number.isSafeInteger(n) && n > 0

// Hash the same ordered fields on the projected snapshot and the live project.
// A new assignment has no handoff reservation. Only ready IDs belong here.
/**
 * @param {Project} project
 * @param {Worker} worker
 * @returns {{receipt:Receipt, brief:Project['brief'] & {decisions:string[]}, messages:string[]} | null}
 */
export function resultContext(project, worker) {
  if (
    !identifier(project?.id) ||
    project.demo ||
    project.activityStale ||
    project.storageHold ||
    !identifier(worker?.id) ||
    worker.archived
  )
    return null
  try {
    const [target, duplicate] = project.workers.filter((w) => w.id === worker.id)
    if (
      target !== worker ||
      duplicate ||
      !Array.isArray(project.tasks) ||
      !Array.isArray(project.notes) ||
      !project.brief ||
      Array.isArray(project.brief)
    )
      return null

    const receipt = briefReceipt(project)
    const current = brief(project)
    if (
      !version(receipt.revision) ||
      receipt.decisions.length > 10 ||
      receipt.decisions.length !== current.decisions.length ||
      receipt.decisions.some((ref) => !identifier(ref.id) || !version(ref.revision)) ||
      new Set(receipt.decisions.map((ref) => ref.id)).size !== receipt.decisions.length ||
      [current.goals, current.constraints, current.conventions].some((value) => typeof value !== 'string')
    )
      return null

    const ready = reviewedQueue(project, worker)
    return ready && { receipt, brief: current, messages: ready.map((m) => m.id) }
  } catch {
    // A malformed record cannot establish an empty brief or queue.
    return null
  }
}
