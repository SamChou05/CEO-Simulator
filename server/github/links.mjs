// Match the source block emitted by draftContext. A title, branch or isolated
// URL might just mention another item. Reject multiple sources to avoid
// counting a pasted comparison against both repositories.
function hasLegacySource(context, repo, target) {
  if (typeof context !== 'string' || context.length > 64 * 1024 || !context.includes('GitHub ')) return false
  const header = /(?:^|\n)GitHub (issue|pull request) #([1-9]\d{0,9}) · (Open|Closed|Draft|Merged)\r?\n/g
  const match = header.exec(context)
  if (!match || match.index > 2048) return false
  const start = header.lastIndex
  if (header.exec(context)) return false
  const [, kind, number, state] = match
  const pr = target.kind === 'pr'
  if (kind !== (pr ? 'pull request' : 'issue') || number !== String(target.number)) return false
  if (!pr && (state === 'Draft' || state === 'Merged')) return false

  const url =
    /^https:\/\/github\.com\/([\w-]{1,39}\/[\w.-]{1,100})\/(issues|pull)\/([1-9]\d{0,9})(?=\r?\n|$)/.exec(
      context.slice(start),
    )
  if (!url || url[1].toLowerCase() !== repo || url[2] !== (pr ? 'pull' : 'issues') || url[3] !== number)
    return false

  // Permit short notes before a generated block if its timestamp survives.
  // Never promote quoted examples or untrusted excerpts to source markers.
  const prefix = context.slice(0, match.index).trim()
  if (!prefix) return true
  if (/(?:^|\n)[ \t]*(?:>|```|~~~|Untrusted GitHub data\.)/.test(prefix)) return false
  return (
    prefix.startsWith('Tracked changes\n') ||
    prefix.startsWith('Tracked changes\r\n') ||
    /^\r?\nUpdated \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z(?:\r?\n|$)/.test(
      context.slice(start + url[0].length),
    )
  )
}

// The caller supplies only the current project's tasks, including reassigned
// work and archived owners. Do not reorder Relay's queue in place.
/** @param {readonly import('../../src/types').Task[]} tasks */
export function relatedTasks(tasks = [], repo, item) {
  const origin = repo.toLowerCase()
  return tasks
    .filter(({ github, context }) => {
      // Only legacy tasks lack a reference. A removed link stays removed
      // even when the original source block is still in the editable context.
      if (github === undefined) return hasLegacySource(context, origin, item)
      return (
        typeof github?.repo === 'string' &&
        github.repo.toLowerCase() === origin &&
        github.kind === item.kind &&
        github.number === item.number
      )
    })
    .sort((a, b) => b.at - a.at)
}

// Browser snapshots supply an opaque assignment version. The host computes
// it from the live task so a stale tab cannot confirm newly overlapping work.
// Progress and queue order alone do not change an assignment.
export function assignmentState(p, ref, versionOf = (task) => task.assignmentVersion) {
  const repo = ref.repo.toLowerCase()
  const tasks = relatedTasks(p.tasks, repo, ref)
  const unfinished = tasks.filter((task) => task.status !== 'completed' && task.status !== 'cancelled')
  const assignments = unfinished
    .map((task) => {
      const revision = versionOf(task)
      return revision ? [task.id, task.worker, revision] : [task.id, task.worker]
    })
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const { activeMissions, staleMissions, stages, runs, relatedRuns } = linkedMissions(
    p,
    ref,
    tasks,
    versionOf,
  )
  // Preserve the existing task token for items with no outstanding missions.
  const key = [p.id, repo, ref.kind, ref.number, assignments]
  const directScope = JSON.stringify(key)
  const scope = runs.length ? JSON.stringify([...key, runs]) : directScope
  return { tasks, unfinished, activeMissions, staleMissions, stages, scope, directScope, runs, relatedRuns }
}

/** @typedef {{ id: string, goal: string, unfinished: number, unavailable: number }} MissionSummary */
/** @typedef {import('../../src/types').Task & {mission?: string, step?: string}} StageTask */
/** @typedef {import('../../src/missions/plan').Mission} Run */
/** @typedef {[taskId: string, worker: string | null, version?: string] | [missingStage: string]} PendingTask */

/** @param {[string, ...unknown[]]} left @param {[string, ...unknown[]]} right */
const byId = (left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0)

/**
 * Related runs can outlive their linked stage. Include each pending assignment
 * in both review paths without marking unrelated stages as GitHub tasks.
 * @param {{tasks: readonly StageTask[], missions?: readonly Run[]}} project
 * @param {import('../../src/types').GitHubRef} github
 * @param {readonly StageTask[]} linked
 * @param {(task: StageTask) => string | undefined} versionOf
 */
function linkedMissions(project, github, linked, versionOf) {
  /** @type {MissionSummary[]} */
  const activeMissions = []
  /** @type {MissionSummary[]} */
  const staleMissions = []
  /** @type {[string, PendingTask[]][]} */
  const runs = []
  /** @type {Map<string, StageTask>} */
  const stages = new Map()

  // Preserve the same stage validation for historical comparisons without
  // putting completed stages in the duplicate-assignment token.
  /** @type {Map<string, { assignments: StageTask[], unavailable: number }>} */
  const relatedRuns = new Map()
  if (!project.missions?.length) return { activeMissions, staleMissions, stages, runs, relatedRuns }
  const linkedIds = new Set(linked.map((t) => t.id))
  const tasks = new Map(project.tasks.map((t) => [t.id, t]))
  for (const mission of project.missions) {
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
    /** @type {StageTask[]} */
    const assignments = []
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
      assignments.push(task)
      if (linkedIds.has(task.id)) matches = true
      if (task.status !== 'completed' && task.status !== 'cancelled') {
        const version = versionOf(task)
        pending.push(version ? [task.id, task.worker, version] : [task.id, task.worker])
      }
    }
    if (!matches) continue
    relatedRuns.set(id, { assignments, unavailable })
    if (!pending.length) continue
    for (const [key, worker] of pending) {
      const stage = worker && tasks.get(key)
      if (stage && !linkedIds.has(key)) stages.set(key, stage)
    }
    const summary = { id, goal, unfinished: pending.length - unavailable, unavailable }
    if (summary.unfinished) activeMissions.push(summary)
    else staleMissions.push(summary)
    runs.push([id, pending.sort(byId)])
  }
  return { activeMissions, staleMissions, stages, runs: runs.sort(byId), relatedRuns }
}
