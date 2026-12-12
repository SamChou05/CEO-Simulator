import { githubRef } from './ref.mjs'
import { assignmentState } from './links.mjs'

/** @typedef {Readonly<{ github: Readonly<import('../../src/types').GitHubRef>, stepId: string }>} MissionSource */
/** @typedef {{ id: string, goal: string, unfinished: number, unavailable: number }} MissionSummary */
/** @typedef {import('../../src/types').Task & {mission?: string, step?: string}} StageTask */
/** @typedef {import('../../src/missions/plan').Mission & {source?: MissionSource | null}} Run */
/** @typedef {[taskId: string, worker: string | null] | [missingStage: string]} PendingTask */

/** @param {unknown} value @param {string} key */
const field = (value, key) => (value == null ? undefined : Object.getOwnPropertyDescriptor(value, key)?.value)

/** @param {unknown} source */
function readSource(source) {
  if (
    !source ||
    typeof source !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(source))
  )
    throw new Error('Invalid GitHub mission source.')
  const github = githubRef(field(source, 'github'))
  const stepId = field(source, 'stepId')
  if (!github || typeof stepId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(stepId))
    throw new Error('Choose a GitHub item and a valid mission stage.')
  return { github, stepId }
}

/**
 * Use the instantiated stage IDs, which differ from saved workflow IDs.
 * @param {unknown} source
 * @param {readonly {id: string}[]} steps
 * @returns {MissionSource | null}
 */
export function validateMissionSource(source, steps) {
  if (source == null) return null
  const { github, stepId } = readSource(source)
  if (
    !Array.isArray(steps) ||
    steps.length > 50 ||
    steps.filter((s) => field(s, 'id') === stepId).length !== 1
  )
    throw new Error('Choose exactly one current mission stage for the GitHub item.')
  return Object.freeze({ github: Object.freeze(github), stepId })
}

/** @param {[string, ...unknown[]]} left @param {[string, ...unknown[]]} right */
const byId = (left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0)

/**
 * Review the live project before creating the isolated mission batch.
 * @param {{id: string, tasks: readonly StageTask[], missions?: readonly Run[]}} project
 * @param {MissionSource} source
 */
export function reviewMissionSource(project, source) {
  const { github, stepId } = readSource(source)
  if (typeof project?.id !== 'string' || !project.id.trim()) throw new Error('Choose the current project.')
  // Mission confirmations retain their independent task and stage membership scope.
  const linked = assignmentState(project, github, () => undefined)
  const unfinished = linked.unfinished.map(({ id, worker, title, status }) => ({ id, worker, title, status }))
  const linkedIds = new Set(linked.tasks.map((t) => t.id))
  const tasks = new Map(project.tasks.map((t) => [t.id, t]))
  /** @type {MissionSummary[]} */
  const activeMissions = []
  /** @type {MissionSummary[]} */
  const staleMissions = []
  /** @type {[string, PendingTask[]][]} */
  const runs = []

  for (const mission of project.missions ?? []) {
    const { id, goal, source: saved } = mission
    const steps = Array.isArray(mission.steps) ? mission.steps : []
    // An explicit run link survives completion or removal of its source task.
    // For older runs only, follow recorded stage assignments, including finished ones.
    if (saved !== undefined) {
      const ref = saved?.github
      if (
        typeof ref?.repo !== 'string' ||
        ref.repo.toLowerCase() !== github.repo.toLowerCase() ||
        ref.kind !== github.kind ||
        ref.number !== github.number
      )
        continue
    } else if (!linkedIds.size || !steps.some((s) => linkedIds.has(s?.task))) continue

    let matches = saved !== undefined
    let unavailable = 0
    /** @type {PendingTask[]} */
    const pending = []
    // A partial snapshot may have lost the entire source stage, including its task ID.
    if (saved && !steps.some((s) => s?.id === saved.stepId)) {
      unavailable++
      pending.push([saved.stepId])
    }
    for (const step of steps) {
      const task = tasks.get(step?.task)
      if (
        !task ||
        (task.mission != null && task.mission !== id) ||
        (task.step != null && task.step !== step.id)
      ) {
        unavailable++
        pending.push([step?.task ?? '', null])
        continue
      }
      if (linkedIds.has(task.id)) matches = true
      if (task.status !== 'completed' && task.status !== 'cancelled')
        pending.push([task.id, task.worker ?? ''])
    }
    if (!matches || !pending.length) continue
    const summary = { id, goal, unfinished: pending.length - unavailable, unavailable }
    if (summary.unfinished) activeMissions.push(summary)
    else staleMissions.push(summary)
    runs.push([id, pending.sort(byId)])
  }
  // Progress, labels and queue order are independent of the reviewed assignments.
  const scope = JSON.stringify([linked.scope, stepId, runs.sort(byId)])
  return { unfinished, activeMissions, staleMissions, scope }
}
