import { plainQuestion } from '../../server/question-title.mjs'
import { guidanceGroups } from './guidanceGroups.mjs'
import { deadline, isPermission } from './signals.mjs'
import {
  checkSourceTuple,
  findingSourceTuple,
  handoffSourceTuple,
  replySourceTuple,
  resultSourceTuple,
} from '../../server/evidence.mjs'

/** @typedef {import('../overview/waits.mjs').Project} Project */
/** @typedef {import('../types').Task} Task */
/** @typedef {import('../types').Issue} Issue */
/** @typedef {Issue & {peerQuestion?: boolean, permissions?: unknown, method?: string, request?: string|number, op?: string}} Request */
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

// Mirror the coordinator's routing checks. An imported final question resumes
// a blocked assignment, while a tool question replies to a specific live turn.
/** @param {Project} project @param {Request} issue @param {import('../types').Worker} owner */
function canAnswer(project, issue, owner) {
  if (owner.archived || owner.run?.stop) return false
  if (project.demo) return issue.request == null
  if (issue.request != null)
    return issue.method === 'relay' && !!owner.run?.turn && owner.run.task === issue.task
  return !!issue.task && !owner.run
}

/** @param {Project[]} projects @param {boolean} grouped @returns {DecisionGroup[]} */
function collectDecisions(projects, grouped) {
  /** @type {DecisionGroup[]} */
  const groups = []
  for (const project of projects) {
    const open = project.issues.filter((issue) => !issue.closed)
    if (!open.length) continue
    const { tasks, downstream } = dependencies(project)
    /** @type {Map<string, Task>} */
    const asking = new Map()
    for (const m of project.messages) {
      if (m.kind !== 'question' || m.dismissed || m.state === 'acted') continue
      const task = m.task && tasks.get(m.task)
      if (task && (!m.from || task.worker === m.from) && !['completed', 'cancelled'].includes(task.status))
        asking.set(m.id, task)
    }
    // A single budget decision represents all denied starts for this root.
    // A message-only denial can still leave an asking assignment waiting.
    /** @type {Map<string, Set<Task>>} */
    const budgets = new Map()
    for (const wait of project.usage?.waits ?? []) {
      if (wait.kind === 'capacity') continue
      const key = 'budget:' + wait.root
      const held = budgets.get(key) ?? new Set()
      const task = wait.task && tasks.get(wait.task)
      if (task && task.worker === wait.worker && task.status === 'queued') held.add(task)
      const sender = wait.message && asking.get(wait.message)
      if (sender) held.add(sender)
      budgets.set(key, held)
    }
    const guidance = grouped ? guidanceGroups(project) : undefined
    /** @type {Map<string, Issue[]>} */
    const requests = new Map()
    for (const issue of open.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))) {
      const matches = guidance?.get(issue)
      if (matches) {
        // The index shares one ordered array per hold. Emit it once and
        // remount the review when its membership changes.
        if (matches[0] === issue)
          requests.set(JSON.stringify([project.id, 'guidance', matches.map((i) => i.id).sort()]), matches)
        continue
      }
      const question = grouped && plainQuestion(issue)
      const key = JSON.stringify(
        question ? [project.id, 'question', question] : [project.id, 'issue', issue.id],
      )
      if (grouped && !question && requests.has(key)) {
        // Ambiguous alert IDs are not evidence of a shared review.
        requests.set(JSON.stringify([project.id, 'duplicate', issue.id, requests.size]), [issue])
      } else {
        if (!requests.has(key)) requests.set(key, [])
        requests.get(key)?.push(issue)
      }
    }

    for (const [key, issues] of requests) {
      /** @type {Set<Task>} */
      const affected = new Set()
      let at = issues[0].at
      for (const issue of issues) {
        at = Math.min(at, issue.at)
        const task = issue.task && tasks.get(issue.task)
        if (task) affected.add(task)
        if (issue.kind === 'budget') {
          for (const held of budgets.get(issue.id) ?? []) affected.add(held)
        }
        // The first delivery in an exchange can be an ordinary finding.
        for (const id of [issue.message, ...(issue.deliveries ?? [])]) {
          const sender = id && asking.get(id)
          if (sender) affected.add(sender)
        }
      }
      const direct = [...affected]
      const blocked = downstream(direct.map((task) => task.id))
      groups.push({ key, project, issues, tasks: direct, blocked, at })
    }
  }

  return groups
}

/** @param {Project[]} projects */
export function decisionGroups(projects) {
  return collectDecisions(projects, true).sort(
    (a, b) =>
      Number(isPermission(b.issues[0])) - Number(isPermission(a.issues[0])) ||
      Number(!!a.project.demo) - Number(!!b.project.demo) ||
      b.blocked.length - a.blocked.length ||
      b.tasks.length - a.tasks.length ||
      a.at - b.at ||
      a.key.localeCompare(b.key),
  )
}

// Individual decisions keep independent answers and downstream counts, even
// for identical questions that can be reviewed together in Attention center.
// Recovery is surfaced separately as Work to check in Overview.
/** @param {Project[]} projects */
export function rankedDecisions(projects) {
  return collectDecisions(projects, false)
    .map(({ project, issues: [issue], tasks: affected, blocked: impact, key }) => ({
      project,
      issue,
      affected,
      impact,
      key,
      recovery: ['interrupted', 'failed', 'delivery'].includes(issue.kind),
    }))
    .sort(
      (a, b) =>
        Number(isPermission(b.issue)) - Number(isPermission(a.issue)) ||
        Number(a.recovery) - Number(b.recovery) ||
        b.impact.length - a.impact.length ||
        a.issue.at - b.issue.at ||
        a.key.localeCompare(b.key),
    )
}

// Keep automatic routing and the stop controls tied to the same turn.
/** @param {Project} p @param {Issue} issue */
export function liveStop(p, issue) {
  if (issue.kind !== 'stop' || issue.closed || !issue.turn) return
  const run = p.workers.find((w) => w.id === issue.worker)?.run
  if (
    run?.turn === issue.turn &&
    run.task === issue.task &&
    run.stopIssue === issue.id &&
    run.stop &&
    !run.finishing
  )
    return run
}

/** @param {Project} project @param {Request} issue */
function awaitingTurn(project, issue) {
  if (issue.kind === 'stop') {
    const run = liveStop(project, issue)
    return !run || !!run.checkingStop
  }
  if (issue.kind === 'decision change' && issue.task) {
    // A changed pin cannot be confirmed while its assignment is running.
    return (
      project.tasks.some((t) => t.id === issue.task && t.status === 'working') ||
      project.workers.some((w) => w.run?.task === issue.task)
    )
  }
  if (issue.request == null) return false
  const run = project.workers.find((w) => w.id === issue.worker)?.run
  // A paused queue still allows a response on the current turn.
  return !!(run?.stop || run?.finishing)
}

// Only automatic navigation prefers actionable requests. Preserve every row,
// its rank and its evidence for direct inspection, even if all are waiting.
/**
 * @template {{project: Project, issue: Issue} | DecisionGroup} T
 * @param {T[]} rows
 */
export function nextDecision(rows) {
  return (
    rows.find((row) =>
      'issue' in row
        ? !awaitingTurn(row.project, row.issue)
        : row.issues.some((i) => !awaitingTurn(row.project, i)),
    ) ?? rows[0]
  )
}

/** @param {number} count */
export function downstreamLabel(count) {
  return count + (count === 1 ? ' downstream task' : ' downstream tasks')
}

/** @param {Project} project @param {Task[]} tasks */
export function downstreamSummary(project, tasks) {
  const owners = [...new Set(tasks.map((task) => task.worker))]
  const names = owners
    .slice(0, 3)
    .map((id) => project.workers.find((w) => w.id === id)?.name || 'Unknown agent')
  return (
    downstreamLabel(tasks.length) +
    ' · ' +
    names.join(', ') +
    (owners.length > names.length ? ' +' + (owners.length - names.length) : '')
  )
}

/** @param {string} id */
const validId = (id) => typeof id === 'string' && id.length > 0 && id === id.trim()

/** @param {Request} issue */
function requestFields(issue) {
  return [
    issue.id,
    plainQuestion(issue),
    issue.worker,
    issue.task,
    issue.reason,
    issue.recommendation,
    issue.result,
    issue.method,
    issue.request,
    issue.op,
    ...(issue.answerVersion === undefined ? [] : [issue.answerVersion]),
  ]
}

/** @param {{id: string}} a @param {{id: string}} b */
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** @param {Task} t */
function taskFields(t) {
  const { evidence } = t
  return [
    t.id,
    t.worker,
    t.title,
    t.context,
    t.expected,
    t.files,
    t.status,
    t.waitReason,
    t.parent,
    t.review,
    [...t.deps].sort(),
    [...(t.codeDeps || [])].sort(),
    deadline(t),
    ...(evidence == null ? [] : [evidence.kind, evidence.edited, evidence.text]),
    ...(evidence?.kind === 'check' ? [checkSourceTuple(evidence.source)] : []),
    ...(evidence?.kind === 'finding' ? [findingSourceTuple(evidence.source)] : []),
    ...(evidence?.kind === 'handoff' ? [handoffSourceTuple(evidence.source)] : []),
    ...(evidence?.kind === 'reply' ? [replySourceTuple(evidence.source)] : []),
    ...(t.handoff ? [resultSourceTuple(t.handoff)] : []),
    ...(t.delegation?.mode === 'shortlist'
      ? [[t.delegation.mode, t.delegation.limit, t.delegation.recipients]]
      : []),
  ]
}

/**
 * Bind a review to the entire set of questions, even when sending to a subset.
 * Keep this signature in memory only. Chat, activity, and list order can change
 * while the user is typing without changing the decision they reviewed.
 * @param {DecisionGroup} group
 * @returns {string}
 */
export function answerScope({ project, issues, tasks, blocked }) {
  if (issues.length < 2 || !validId(project.id)) return ''
  const title = plainQuestion(issues[0])
  const ids = new Set(issues.map((i) => i.id))
  if (!title || ids.size !== issues.length) return ''

  // Check both sides in case the displayed group has gone stale within the project.
  const current = project.issues.filter((i) => ids.has(i.id) || plainQuestion(i) === title).sort(byId)
  const requests = [...issues].sort(byId).map(requestFields)
  if (
    current.length !== issues.length ||
    JSON.stringify(current.map(requestFields)) !== JSON.stringify(requests)
  )
    return ''

  const workers = new Map(project.workers.map((w) => [w.id, w]))
  const { tasks: assignments, downstream } = dependencies(project)
  if (workers.size !== project.workers.length || assignments.size !== project.tasks.length) return ''
  /** @type {Set<Task>} */
  const direct = new Set()
  for (const issue of current) {
    const worker = workers.get(issue.worker)
    if (
      !validId(issue.id) ||
      plainQuestion(issue) !== title ||
      !validId(issue.worker) ||
      !worker ||
      !canAnswer(project, issue, worker)
    )
      return ''
    if (issue.task != null) {
      const task = assignments.get(issue.task)
      if (!task || task.worker !== worker.id || task.status !== 'blocked') return ''
      direct.add(task)
    }
  }

  const work = [...tasks, ...blocked].sort(byId)
  const affected = [...direct, ...downstream([...direct].map((t) => t.id))].sort(byId)
  if (work.length !== affected.length) return ''
  const context = work.map(taskFields)
  // A fresh group already points at the project's tasks. Only serialize long
  // instructions and evidence again when comparing a detached snapshot.
  for (const [i, task] of affected.entries()) {
    if (work[i] !== task && JSON.stringify(context[i]) !== JSON.stringify(taskFields(task))) return ''
  }
  const owners = new Set([...current, ...work].map((item) => item.worker))
  const people = [...owners].sort().map((id) => {
    const w = workers.get(id)
    return [id, w?.name, w?.role, w?.codex, w?.cwd, w?.branch, w?.run?.turn]
  })
  return JSON.stringify([
    project.id,
    project.name,
    !!project.demo,
    project.cwd,
    project.branch,
    requests,
    people,
    context,
  ])
}

/**
 * @param {DecisionGroup | undefined} group
 * @param {string} scope
 * @param {string[]} ids
 * @param {string} answer
 * @returns {{ids:string[],title:string,answer:string,expectedAnswerVersions?:string[]} | undefined}
 */
export function groupAnswer(group, scope, ids, answer) {
  if (
    !group ||
    !scope ||
    typeof answer !== 'string' ||
    !answer.trim() ||
    !Array.isArray(ids) ||
    ids.length < 2 ||
    ids.length > 25 ||
    new Set(ids).size !== ids.length ||
    scope !== answerScope(group)
  )
    return
  const candidates = new Set(group.issues.map((i) => i.id))
  for (const id of ids) if (!validId(id) || !candidates.has(id)) return
  const payload = { ids: [...ids], title: plainQuestion(group.issues[0]), answer: answer.trim() }
  const expectedAnswerVersions = group.issues.map((i) => i.answerVersion).sort()
  if (expectedAnswerVersions.every((version) => version === undefined)) return payload
  if (expectedAnswerVersions.every((version) => typeof version === 'string'))
    return { ...payload, expectedAnswerVersions }
}
