import { prerequisiteReview } from '../attention/codeWait.mjs'
import { gateAction, workGate } from '../attention/workGate.mjs'
import { stalledHandoffs } from './stalledHandoffs.mjs'
import { pausedRecipient } from '../../server/paused-recipient.mjs'

/** @typedef {import('../overview/waits.mjs').Project} Project */
/** @typedef {import('../types').Task} Task */
/** @typedef {import('../types').Issue} Issue */
/** @typedef {import('../types').Panel} Panel */
/** @typedef {NonNullable<ReturnType<typeof workGate>>} Gate */
/** @typedef {{key:string,label:string,panel:Panel,title:string,owner?:string,cause:string}} Action */

const live = (task) => task && task.status !== 'completed' && task.status !== 'cancelled'

/** @template {{id:string}} T @param {T[]} rows @returns {Map<string,T>} */
function unique(rows) {
  const seen = new Set()
  const result = new Map()
  for (const row of rows) {
    if (seen.has(row.id)) result.delete(row.id)
    else if (row.id) result.set(row.id, row)
    seen.add(row.id)
  }
  return result
}

// Include implicit delegates while a lead is still collecting results. A
// completed branch ends the path, even if its old dependencies still exist.
/** @param {Map<string,Task>} tasks @param {Map<string,number>} stages */
function reach(tasks, stages) {
  const children = new Map()
  for (const task of tasks.values()) {
    if (!task.parent || !live(task)) continue
    if (!children.has(task.parent)) children.set(task.parent, [])
    children.get(task.parent).push(task.id)
  }
  /** @type {Map<string,Set<number>>} */
  const affected = new Map()
  for (const [root, number] of stages) {
    const path = new Set([root])
    for (const id of path) {
      const t = tasks.get(id)
      if (!t || !live(t)) continue
      if (!affected.has(id)) affected.set(id, new Set())
      affected.get(id).add(number)
      for (const dep of [...t.deps, ...(t.codeDeps ?? []), ...(children.get(id) ?? [])]) path.add(dep)
    }
  }
  return affected
}

const kinds = new Map([
  ['permission', 'Permission'],
  ['approval', 'Permission'],
  ['stop', 'Stop'],
  ['overlap', 'File overlap'],
  ['review', 'Review'],
  ['dependency', 'Prerequisites'],
  ['check', 'Check'],
  ['budget', 'Turn limit'],
  ['effort', 'Reasoning hold'],
  ['exchange', 'Exchange'],
  ['question', 'Question'],
  ['input', 'Input'],
  ['delivery', 'Delivery'],
  ['decision change', 'Decision'],
])

const recovery = new Map([
  ['failed', 'Failed'],
  ['interrupted', 'Interrupted'],
  ['blocked', 'Inspect task'],
])

/**
 * Count actual intervention targets, never the number of paths to them.
 * Use live Inbox gates for checks and limits. A check result, a full turn
 * meter or a routine wait for capacity cannot by itself authorize a prompt.
 * @param {Project} project
 * @param {import('./plan').Mission} mission
 * @param {Issue[]} [threadRequests] Blocking requests without an assignment.
 * @param {{capacity?:import('../types').WorkspaceCapacity, offline:(worker:import('../types').Worker)=>boolean}} [environment]
 */
export function missionStalls(project, mission, threadRequests = [], environment) {
  const tasks = unique(project.tasks)
  const workers = unique(project.workers)
  const issues = unique(project.issues)
  const stages = new Map()
  mission.steps.forEach(({ task }, i) => {
    if (!stages.has(task)) stages.set(task, i + 1)
  })
  const affected = reach(tasks, stages)
  // The active graph is already known. Do not rebuild indexes over every
  // historical project task inside workGate for each of up to 50 stages.
  const p = {
    ...project,
    tasks: [...affected.keys()].map((id) => tasks.get(id)),
    issues: [...issues.values()].filter((i) => !i.closed),
  }
  /** @type {Map<string,Task>} */
  const first = new Map()
  for (const t of project.tasks) if (t.status === 'queued' && !first.has(t.worker)) first.set(t.worker, t)
  const covered = new Set()
  /** @type {Map<string, Gate>} */
  const gates = new Map()
  /** @type {Map<string, Action & {numbers:Set<number>}>} */
  const actions = new Map()
  const total = new Set()

  /** @param {Action} action @param {string} id */
  function add(action, id) {
    const numbers = affected.get(id)
    if (!numbers) return
    let entry = actions.get(action.key)
    if (!entry) {
      entry = { ...action, numbers: new Set() }
      actions.set(action.key, entry)
    }
    for (const number of numbers) {
      entry.numbers.add(number)
      total.add(number)
    }
  }

  // The same request can reach different assignments through a shared
  // budget or a peer delivery. Keep each origin once, even through diamonds.
  const requests = new Set()
  /** @param {Gate} gate */
  function request(gate) {
    const { issue, task: id } = gate
    const key = JSON.stringify([issue.id, id])
    if (requests.has(key)) return
    requests.add(key)
    covered.add(id)
    const task = tasks.get(id)
    const { label, panel } = gateAction(p, gate)
    const budget = issue.kind === 'budget'
    const title = budget ? issue.reason || issue.title : issue.title
    const origin =
      budget || !task
        ? ''
        : stages.has(id)
          ? 'Stage ' + stages.get(id) + ' · '
          : 'Prerequisite · ' + task.title + ' · '
    add(
      {
        key: 'issue:' + issue.id,
        label: recovery.get(issue.kind) || label,
        cause: kinds.get(issue.kind) || recovery.get(issue.kind) || 'Request',
        panel: issue.kind === 'check' ? { ...panel, tab: 'checks' } : panel,
        title: origin + title,
        owner: budget ? undefined : workers.get(issue.worker)?.name,
      },
      id,
    )
  }
  for (const id of stages.keys()) {
    const primary = workGate(p, tasks.get(id), request)
    if (primary) gates.set(id, primary)
  }

  // An open recovery holds the same owner's queue even after another
  // stage confirms its pins. Extend that one action to the queued head
  // and its dependents, without attributing unrelated reviews to the run.
  const recoveries = p.issues.filter(({ kind, task, worker }) => {
    if (!task || !stages.has(task) || (kind !== 'interrupted' && kind !== 'failed')) return false
    const stopped = tasks.get(task)
    return stopped?.status === kind && stopped.worker === worker
  })
  /** @type {Map<string,Issue[]>} */
  const threads = new Map()
  for (const issue of [...threadRequests, ...recoveries]) {
    const head = first.get(issue.worker)
    if (!head || !affected.has(head.id) || issue.closed || issues.get(issue.id) !== issue) continue
    if (!threads.has(head.id)) threads.set(head.id, [])
    threads.get(head.id).push(issue)
    request({ issue, task: head.id, direct: true })
  }

  function paused(worker, id) {
    add(
      {
        key: 'queue:' + worker.id,
        label: 'Open paused queue',
        cause: 'Paused queue',
        title: worker.name,
        panel: { kind: 'thread', id: worker.id },
      },
      id,
    )
  }
  for (const id of affected.keys()) {
    if (covered.has(id)) continue
    const task = tasks.get(id)
    const worker = workers.get(task.worker)
    const repair =
      task.status === 'waiting' &&
      task.deps.some((dep) => {
        const other = tasks.get(dep)
        return !other || (other.status === 'cancelled' && other.parent !== id)
      })
    const review = prerequisiteReview(project, task, tasks)
    const label = recovery.get(task.status) || (repair && 'Edit prerequisites') || review?.action
    if (label) {
      add(
        {
          key: 'task:' + id,
          label,
          cause: review?.label || recovery.get(task.status) || 'Prerequisites',
          title: (stages.has(id) ? 'Stage ' + stages.get(id) : 'Prerequisite') + ' · ' + task.title,
          owner: review?.owner ?? worker?.name,
          panel: review?.panel ?? { kind: 'task', id, ...(repair && { tab: 'edit' }) },
        },
        id,
      )
    } else if (
      task.status === 'queued' &&
      worker?.queuePaused &&
      !worker.archived &&
      worker.run?.task !== id
    ) {
      paused(worker, id)
    }
  }
  for (const m of p.messages) {
    if (m.kind !== 'question' || !m.task || !affected.has(m.task) || tasks.get(m.task)?.worker !== m.from)
      continue
    const recipient = pausedRecipient(project, m)
    if (recipient) paused(recipient, m.task)
  }

  const items = [...actions.values()].map(({ numbers, ...action }) => ({
    ...action,
    stages: [...numbers].sort((a, b) => a - b),
  }))
  items.sort(
    (a, b) => b.stages.length - a.stages.length || a.stages[0] - b.stages[0] || a.key.localeCompare(b.key),
  )
  const stalled = stalledHandoffs(project, { tasks, workers, issues, stages, affected, items }, environment)
  if (stalled) {
    const name = (id) => {
      const label = workers.get(id).name
      return project.workers.some((w) => w.id !== id && w.name.toLowerCase() === label.toLowerCase())
        ? label + ' (' + id + ')'
        : label
    }
    for (const item of items) {
      const m = stalled.get(item.panel.id)
      item.cause = 'Stalled handoff'
      item.label = 'Review unanswered question'
      item.owner = name(m.from)
      item.title = 'Received by ' + name(m.to) + ' · No linked reply · ' + item.title
    }
  }
  const counts = new Map()
  for (const { cause } of items) counts.set(cause, (counts.get(cause) ?? 0) + 1)
  const breakdown = [...counts].map(([cause, n]) => (n === 1 ? cause : cause + ' ×' + n)).join(' · ')
  return { items, stalled, affected: total.size, gates, tasks, breakdown, first, threads }
}
