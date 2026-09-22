import { isPermission } from './signals.mjs'

/** @typedef {import('../overview/waits.mjs').Project} Project */
/** @typedef {import('../types').Task} Task */
/** @typedef {import('../types').Issue} Issue */
/** @typedef {{issue:Issue, task:string, direct:boolean}} Gate */

/** @param {Issue} issue */
function rank(issue) {
  if (isPermission(issue)) return 0
  return ['exchange', 'check', 'decision change'].includes(issue.kind) ? 2 : 1
}

/**
 * An assignment's own request comes first. For unmet prerequisites, put
 * permissions ahead of nearer routine holds. Break ties independently of
 * dependency, inbox and usage ordering.
 * @param {Gate} a @param {Gate} b @param {Map<string, number>} distance
 */
function compare(a, b, distance) {
  return (
    Number(b.direct) - Number(a.direct) ||
    rank(a.issue) - rank(b.issue) ||
    distance.get(a.task) - distance.get(b.task) ||
    a.issue.at - b.issue.at ||
    a.issue.id.localeCompare(b.issue.id) ||
    a.task.localeCompare(b.task)
  )
}

/**
 * Return an open request for the affected assignment. Its ID can differ
 * from issue.task, e.g. a shared budget or a question held at a teammate.
 * @param {Project} p @param {Task | undefined} t
 * @param {(gate: Gate) => void} [visit] Observe each matching edge without changing the primary request.
 * @returns {Gate | undefined}
 */
export function workGate(p, t, visit) {
  if (!t || t.status === 'completed' || t.status === 'cancelled' || !p.issues.some((i) => !i.closed)) return
  const tasks = new Map()
  const children = new Map()
  for (const task of p.tasks) {
    if (task.status === 'completed' || task.status === 'cancelled') continue
    tasks.set(task.id, task)
    if (!task.parent) continue
    if (!children.has(task.parent)) children.set(task.parent, [])
    children.get(task.parent).push(task.id)
  }
  if (!tasks.has(t.id) || tasks.get(t.id).worker !== t.worker) return

  // Walk backwards through the live edges in decisionGroups, including
  // delegates a lead must collect before they appear in its explicit deps.
  const distance = new Map([[t.id, 0]])
  for (const [id, depth] of distance) {
    const task = tasks.get(id)
    for (const dep of [...(task.deps ?? []), ...(task.codeDeps ?? []), ...(children.get(id) ?? [])]) {
      if (tasks.has(dep) && !distance.has(dep)) distance.set(dep, depth + 1)
    }
  }

  /** @type {Gate | undefined} */
  let best
  /** @param {Issue} issue @param {string | undefined} id @param {string | undefined} worker */
  function offer(issue, id, worker) {
    if (!id || !distance.has(id) || (worker && tasks.get(id).worker !== worker)) return
    const candidate = { issue, task: id, direct: id === t.id }
    visit?.(candidate)
    if (!best || compare(candidate, best, distance) < 0) best = candidate
  }
  // Only an unanswered question holds its sender's assignment. A finding
  // from the same worker, or a request about another task, is unrelated.
  let questions
  function question(issue, id, recipient) {
    if (!id) return
    questions ??= new Map(
      p.messages
        .filter((m) => m.kind === 'question' && !m.dismissed && m.state !== 'acted')
        .map((m) => [m.id, m]),
    )
    const m = questions.get(id)
    if (m && (!recipient || m.to === recipient)) offer(issue, m.task, m.from)
  }
  const budgets = new Map()
  for (const issue of p.issues) {
    if (issue.closed) continue
    if (issue.kind === 'budget') {
      budgets.set(issue.id, issue)
      continue
    }
    offer(issue, issue.task, issue.worker)
    question(issue, issue.message)
    for (const message of issue.deliveries ?? []) question(issue, message)
  }
  // Budget alerts name one example. Live denials identify every current owner.
  for (const wait of p.usage?.waits ?? []) {
    if (wait.kind === 'capacity') continue
    const issue = budgets.get('budget:' + wait.root)
    if (!issue) continue
    if (tasks.get(wait.task)?.status === 'queued') offer(issue, wait.task, wait.worker)
    question(issue, wait.message, wait.worker)
  }
  return best
}

const moveBriefPrefix = 'move-brief:'

/** @param {Issue} issue */
export function isMoveBrief(issue) {
  return issue.kind === 'decision change' && !!issue.task && issue.id === moveBriefPrefix + issue.task
}

// Derived issue IDs open their source instead of a resolvable Inbox request.
/** @param {string} id */
export function derivedIssuePanel(id) {
  if (id.startsWith('budget:')) return { kind: 'usage', id }
  for (const prefix of ['task-check:', 'decision-change:', moveBriefPrefix])
    if (id.startsWith(prefix)) return { kind: 'task', id: id.slice(prefix.length) }
}

/** @type {Record<string, string>} */
const labels = {
  budget: 'Review budget',
  effort: 'View reasoning hold',
  question: 'Review question',
  review: 'Review result',
  exchange: 'Review exchange',
  check: 'Review check',
  'decision change': 'Review decision',
  dependency: 'Review prerequisites',
}

/**
 * @param {Project} p @param {Gate} gate
 * @returns {{label: string, hint: string, panel: import('../types').Panel}}
 */
export function gateAction(p, { issue, task, direct }) {
  const { kind, id, title } = issue
  const prerequisite = !direct && p.tasks.find((t) => t.id === task)
  const panel =
    kind === 'budget'
      ? { kind: 'usage', id }
      : kind === 'check' || kind === 'decision change'
        ? { kind: 'task', id: task }
        : { kind: 'issue', id }
  const hint = prerequisite
    ? 'Prerequisite · ' + prerequisite.title
    : (kind === 'budget' || kind === 'effort') && issue.reason
      ? issue.reason
      : title
  const label = isPermission(issue)
    ? 'Review permission'
    : isMoveBrief(issue)
      ? 'Review shared guidance'
      : labels[kind] || 'Review request'
  return { label, hint, panel }
}
