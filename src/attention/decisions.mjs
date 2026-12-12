import { isPermission } from './signals.mjs'

/** @typedef {import('../types').Project} Project */
/** @typedef {import('../types').Task} Task */
/** @typedef {import('../types').Issue} Issue */
/** @typedef {{key: string, project: Project, issues: Issue[], tasks: Task[], blocked: Task[], at: number}} DecisionGroup */

/** @param {Project} project */
function dependencies(project) {
  const tasks = new Map(project.tasks.map((task) => [task.id, task]))
  /** @type {Map<string, Task[]>} */
  const dependents = new Map()
  /** @param {string} id @param {Task} dependent */
  function add(id, dependent) {
    if (!dependents.has(id)) dependents.set(id, [])
    dependents.get(id)?.push(dependent)
  }

  const live = project.tasks.filter((t) => t.status !== 'completed' && t.status !== 'cancelled')
  const active = new Set(live.map((t) => t.id))
  for (const task of live) {
    for (const id of task.deps) add(id, task)
    for (const id of task.codeDeps || []) add(id, task)
    // A lead must collect its delegated results even before the scheduler adds explicit deps.
    const lead = task.parent && tasks.get(task.parent)
    if (lead && active.has(lead.id)) add(task.id, lead)
  }

  /** @param {string[]} taskIds */
  function downstream(taskIds) {
    const seen = new Set(taskIds.filter((id) => active.has(id)))
    const blocked = []
    // Set iteration also visits newly added IDs. A diamond or cycle never counts a task twice.
    for (const id of seen) {
      for (const task of dependents.get(id) || []) {
        if (seen.has(task.id)) continue
        seen.add(task.id)
        blocked.push(task)
      }
    }
    return blocked
  }

  return { tasks, downstream }
}

/** @param {Project} project @param {string[]} taskIds @returns {Task[]} */
export function impactedTasks(project, taskIds) {
  return dependencies(project).downstream(taskIds)
}

/** @param {Project[]} projects @returns {DecisionGroup[]} */
export function decisionGroups(projects) {
  /** @type {DecisionGroup[]} */
  const groups = []
  for (const project of projects) {
    const open = project.issues.filter((issue) => !issue.closed)
    if (!open.length) continue
    const { tasks, downstream } = dependencies(project)
    const waiting = new Map(
      project.messages
        .filter((m) => m.kind === 'question' && !m.dismissed && m.state !== 'acted')
        .map((m) => [m.id, m.task]),
    )
    /** @type {Map<string, Issue[]>} */
    const byQuestion = new Map()
    for (const issue of open.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))) {
      // Peer escalations can have identical truncated titles. Only match full, plain questions.
      const question = issue.kind === 'question' && !issue.message && !issue.questions && issue.title.trim()
      const key = JSON.stringify(
        question ? [project.id, 'question', question] : [project.id, 'issue', issue.id],
      )
      if (!byQuestion.has(key)) byQuestion.set(key, [])
      byQuestion.get(key)?.push(issue)
    }

    for (const [key, issues] of byQuestion) {
      /** @type {Set<Task>} */
      const affected = new Set()
      for (const issue of issues) {
        // A failed delivery may have no recipient assignment but still hold the sender.
        for (const id of [issue.task, issue.message && waiting.get(issue.message)]) {
          const task = id && tasks.get(id)
          if (task) affected.add(task)
        }
      }
      const direct = [...affected]
      const blocked = downstream(direct.map((task) => task.id))
      groups.push({ key, project, issues, tasks: direct, blocked, at: issues[0].at })
    }
  }

  return groups.sort(
    (a, b) =>
      Number(isPermission(b.issues[0])) - Number(isPermission(a.issues[0])) ||
      Number(!!a.project.demo) - Number(!!b.project.demo) ||
      b.blocked.length - a.blocked.length ||
      b.tasks.length - a.tasks.length ||
      a.at - b.at ||
      a.key.localeCompare(b.key),
  )
}
