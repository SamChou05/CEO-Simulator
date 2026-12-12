import { githubRef } from './ref.mjs'
import { assignmentState } from './links.mjs'

/** @typedef {Readonly<{ github: Readonly<import('../../src/types').GitHubRef>, stepId: string }>} MissionSource */
/** @typedef {import('../../src/types').Task & {mission?: string, step?: string}} StageTask */
/** @typedef {import('../../src/missions/plan').Mission & {source?: MissionSource | null}} Run */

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

/**
 * Review the live project before creating the isolated mission batch.
 * @param {{id: string, tasks: readonly StageTask[], missions?: readonly Run[]}} project
 * @param {MissionSource} source
 * @param {(task: StageTask) => string | undefined} [versionOf]
 */
export function reviewMissionSource(project, source, versionOf) {
  const { github, stepId } = readSource(source)
  if (typeof project?.id !== 'string' || !project.id.trim()) throw new Error('Choose the current project.')
  const linked = assignmentState(project, github, versionOf)
  const unfinished = linked.unfinished.map(({ id, worker, title, status }) => ({ id, worker, title, status }))
  const { activeMissions, staleMissions } = linked
  const scope = JSON.stringify([linked.directScope, stepId, linked.runs])
  return { unfinished, activeMissions, staleMissions, scope }
}
