import { assignmentVersion } from '../assignment-version.mjs'
import { githubRef } from './ref.mjs'
import { assignmentState } from './links.mjs'

export { assignmentState, relatedTasks } from './links.mjs'

// Call synchronously at task creation before inserting into the project.
// Older clients can still create a first assignment without a confirmation.
export function githubAssignment(p, a) {
  const ref = githubRef(a.github)
  if (!ref) return null
  const { unfinished, activeMissions, staleMissions, scope } = assignmentState(p, ref, assignmentVersion)
  if (a.expectedGitHub === undefined && !unfinished.length && !activeMissions.length && !staleMissions.length)
    return ref
  if (a.expectedGitHub !== scope)
    throw new Error('Linked GitHub tasks changed. Review the current tasks and missions before assigning.')
  return ref
}
