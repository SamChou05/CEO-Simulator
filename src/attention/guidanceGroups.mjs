import { groupReviewSources } from '../../server/guidance-group.mjs'
import { isMoveBrief } from './workGate.mjs'

/** @typedef {import('../types').Issue} Issue */

/**
 * Resolve exact open alerts within one project snapshot. The task panel
 * still owns selection and the server verifies every assignment on submit.
 * @param {import('../types').Project} project
 * @returns {Map<Issue, Issue[]>}
 */
export function guidanceGroups(project) {
  const matches = new Map()
  const alerts = project.issues.filter((i) => !i.closed && isMoveBrief(i))
  if (alerts.length < 2 || !Array.isArray(project.tasks) || !Array.isArray(project.workers)) return matches
  const seen = new Set()
  const ambiguous = new Set()
  for (const { id } of project.issues) {
    if (seen.has(id)) ambiguous.add(id)
    seen.add(id)
  }
  const priorFor = groupReviewSources(project)
  const tasks = new Map(project.tasks.map((t) => [t.id, t]))
  const workers = new Map(project.workers.map((w) => [w.id, w]))
  const groups = new Map()
  for (const issue of alerts) {
    const task = tasks.get(issue.task)
    if (
      ambiguous.has(issue.id) ||
      !task?.assignmentVersion ||
      task.worker !== issue.worker ||
      !workers.get(issue.worker)?.missionVersion
    )
      continue
    const prior = priorFor(task)
    if (!prior) continue
    // Include the order, independent of JSON property insertion order.
    const key = JSON.stringify([prior.revision, prior.decisions.map((d) => [d.id, d.revision])])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(issue)
  }
  for (const members of groups.values()) {
    if (members.length > 1) for (const issue of members) matches.set(issue, members)
  }
  return matches
}
