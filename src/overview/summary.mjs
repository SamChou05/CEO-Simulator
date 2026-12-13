import { openPeerIssue } from '../../server/peer-exchange.mjs'
import { maxGuidanceGroup } from '../../server/guidance-group.mjs'
import { displayId } from '../displayId.mjs'
import { guidanceGroups } from '../attention/guidanceGroups.mjs'
import { queueHints } from '../taskQueue.mjs'
import { budgetHolds, isBudgetWarning } from '../attention/catchup.mjs'
import { rankedDecisions } from '../attention/decisions.mjs'
import { isMoveBrief } from '../attention/workGate.mjs'
import { isPermission } from '../attention/signals.mjs'

/** @typedef {import('./waits.mjs').Project} Project */
/** @typedef {import('../types').Task} Task */
/** @typedef {import('./waits.mjs').WorkSignal & {affected?:Task[], impact?:Task[], guidance?:string, peerIssue?:import('../types').Issue}} Row */

const reviewKinds = new Set([
  'decision',
  'handoff',
  'issue',
  'warning',
  'note',
  'task',
  'question',
  'mission',
])

/** @param {import('../types').Log} event */
function reviewable(event) {
  if (event.kind !== 'settings') return reviewKinds.has(event.kind)
  if (event.usage) return ['usageLimits', 'usageRenew', 'usageMissionIncrease'].includes(event.usage.action)
  // Older settings events only recorded the outcome as text.
  return (
    event.text.startsWith('Raised the mission limit for “') ||
    event.text.startsWith('Renewed the turn budget for ') ||
    event.text === 'Updated project turn limits'
  )
}

/** @param {Project[]} projects @param {number} cutoff */
export function reviewActivity(projects, cutoff = 0) {
  return projects
    .flatMap((p) => {
      const current = new Set(budgetHolds(p).values())
      return p.events
        .filter((e) => e.at > cutoff && reviewable(e))
        .map((e) => ({
          p,
          e: isBudgetWarning(e) && !current.has(e) ? { ...e, text: 'Past budget hold' } : e,
        }))
    })
    .sort((a, b) => b.e.at - a.e.at)
}

/** @type {Record<string, string>} */
const kinds = {
  budget: 'Turn limit',
  effort: 'Reasoning hold',
  'decision change': 'Decision changed',
  review: 'Review',
  question: 'Question',
  input: 'Input',
  overlap: 'File conflict',
  dependency: 'Prerequisite',
  failed: 'Failed',
  interrupted: 'Interrupted',
  exchange: 'Exchange paused',
  check: 'Check required',
  delivery: 'Delivery',
}

// Count the full project group even when a search shows only one member.
/** @param {Project[]} projects */
export function guidanceCueFor(projects) {
  const cues = new Map()
  for (const project of projects) {
    const groups = guidanceGroups(project)
    if (!groups.size) continue
    const identify = displayId(project.tasks.map((t) => t.id))
    const labels = new Map()
    for (const [issue, members] of groups) {
      const count = members.length
      const limit = count > maxGuidanceGroup ? `up to ${maxGuidanceGroup} of ` : ''
      labels.set(issue, `#${identify(issue.task)} · Review together · ${limit}${count} tasks`)
    }
    cues.set(project, labels)
  }
  /** @param {Project} project @param {import('../types').Issue} issue @returns {string|undefined} */
  return (project, issue) => cues.get(project)?.get(issue)
}

/**
 * Each button opens one actual request. Duplicate questions can have entirely
 * different downstream work, so never attribute the whole group to one answer.
 * @param {Project[]} projects
 */
export function decisionRows(projects) {
  const guidance = guidanceCueFor(projects)
  // Ranking can pick a different issue than a panel lookup when IDs collide.
  // Guard the destination even if the ordinary issue sorts ahead of its peer.
  const peerIds = new Map()
  for (const p of projects) {
    if (!p.demo) peerIds.set(p, new Set(p.issues.filter(openPeerIssue).map((i) => i.id)))
  }
  /** @type {Row[]} */
  const decisions = []
  /** @type {Row[]} */
  const interruptions = []
  for (const { project, issue, affected, impact, recovery, key } of rankedDecisions(projects)) {
    const { id, kind, worker, at, title } = issue
    const peerTarget = peerIds.get(project)?.has(id)
    const hold = kind === 'budget' || kind === 'exchange'
    const [task] = affected
    const detail =
      issue.reason || (issue.recommendation && 'Suggested by the agent · ' + issue.recommendation)
    const rows = recovery ? interruptions : decisions
    rows.push({
      key,
      project,
      panel: { kind: kind === 'budget' ? 'usage' : 'issue', id },
      worker,
      at,
      label: isPermission(issue)
        ? 'Permission'
        : isMoveBrief(issue)
          ? 'Shared guidance changed'
          : kinds[kind] || 'Decision',
      title,
      guidance: guidance(project, issue),
      ...(peerTarget && { peerIssue: issue }),
      detail:
        hold && affected.length > 1
          ? [affected.length + ' directly affected tasks', detail].filter(Boolean).join(' · ')
          : detail,
      affected,
      impact,
      secondary:
        !peerTarget && task && (recovery || (hold && affected.length === 1))
          ? { label: 'Open task · ' + task.title, panel: { kind: 'task', id: task.id } }
          : undefined,
    })
  }
  return { decisions, interruptions }
}

/** @param {import('../missions/plan').MissionProject} p */
export function missionProgress(p) {
  const status = new Map(p.tasks.map((t) => [t.id, t.status]))
  return (p.missions || [])
    .map(({ id, goal, steps, at }) => {
      const stages = steps.map((s) => status.get(s.task))
      const complete = stages.filter((s) => s === 'completed').length
      const cancelled = stages.filter((s) => s === 'cancelled').length
      const missing = stages.filter((s) => !s).length
      const total = stages.length
      return { id, goal, at, complete, total, cancelled, missing, active: complete + cancelled < total }
    })
    .sort((a, b) => Number(b.active) - Number(a.active) || b.at - a.at)
}

/** @param {Project} p */
export function capacity(p) {
  // Usage counts reservations and message turns, even when there is no
  // working task. The team size limit controls hiring, not concurrency.
  const active =
    p.usage?.workers?.filter((w) => w.active).length ??
    p.workers.filter((w) => w.run || p.tasks.some((t) => t.worker === w.id && t.status === 'working')).length
  const limit = p.usage?.limits?.concurrent
  return { active, limit }
}

/**
 * Show concrete waits first. Don't repeat tasks already shown in either
 * action list, including a queued task with a pending budget decision.
 * @param {Project} project @param {Row[]} signals @returns {Row[]}
 */
export function assignments(project, signals) {
  const reported = new Set(project.issues.filter((i) => !i.closed).map((i) => i.task))
  // Several stage owners can share a single mission budget decision.
  for (const hold of project.usage?.waits ?? []) reported.add(hold.task)
  const rows = []
  for (const row of signals) {
    if (row.project.id !== project.id) continue
    if (row.panel.kind === 'task') reported.add(row.panel.id)
    if (row.routine) rows.push(row)
  }
  let hints
  for (const status of ['working', 'queued']) {
    for (const task of project.tasks) {
      if (task.status !== status || reported.has(task.id)) continue
      if (status === 'queued') hints ??= queueHints(project.tasks)
      const hint = hints?.get(task)
      rows.push({
        key: JSON.stringify([project.id, 'task', task.id]),
        project,
        panel: { kind: 'task', id: task.id },
        title: hint ? hint + ' · ' + task.title : task.title,
        label: status === 'working' ? 'Working' : 'Queued',
        at: task.at,
        worker: task.worker,
      })
    }
  }
  return rows
}
