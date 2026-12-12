import { capacityPreview } from '../missions/capacityPreview.mjs'
import { missionChoices, uniqueById } from '../missions/missionChoices'
import type { MissionProject } from '../missions/plan'
import { messageTaskIds, taskMissions } from '../missions/scope'
import { live } from '../model'
import type { Project } from '../types'
import { budgetProgress, nearLimit } from '../usage/progress.mjs'
import type { UsageSnapshot } from '../usage/Usage'

type Source = MissionProject & { usage?: UsageSnapshot }
export type Counter = { label: 'turns' | 'peer turns' | 'lifetime turns'; used: number; cap: number }
type Watch = { key: string; title: string; source: string; counters: Counter[]; atLimit: boolean }

function counter(label: Counter['label'], used: number, cap?: number): Counter[] {
  if (!cap || cap < 1 || !Number.isSafeInteger(cap) || !Number.isSafeInteger(used)) return []
  return used >= cap || nearLimit(used, cap) ? [{ label, used, cap }] : []
}

function capacityWaits(projects: Source[]) {
  const workspace = new Set<string>()
  let waiting = 0
  for (const p of projects) {
    if (p.demo) continue
    // The server selects ready workers. Task and delivery waits can share a worker.
    for (const wait of p.usage?.waits ?? []) {
      if (wait.kind !== 'capacity') continue
      if ('workspace' in wait && wait.workspace === true) workspace.add(JSON.stringify([p.id, wait.worker]))
      else waiting++
    }
  }
  return { waiting, workspaceWaiting: workspace.size }
}

export function workspaceWaiting(projects: Project[]): number {
  return capacityWaits(projects).workspaceWaiting
}

// A mission can still have work after its last stage closes, including a
// delegated assignment or a peer delivery charged to the original task.
function missionOwners(p: Source) {
  const membership = taskMissions(p)
  const owners = new Map<string, Set<string>>()
  function include(task: string | undefined, worker: string) {
    const mission = task && membership.get(task)
    if (!mission) return
    const ids = owners.get(mission.id) ?? new Set<string>()
    ids.add(worker)
    owners.set(mission.id, ids)
  }
  for (const task of p.tasks) if (live(task)) include(task.id, task.worker)
  const deliveries = new Set(p.workers.map((w) => w.run?.delivery).filter(Boolean))
  const tasks = messageTaskIds(p.messages)
  for (const m of p.messages) {
    if (deliveries.has(m.id) || (m.state === 'sent' && !m.defer && !m.failed && !m.dismissed && !m.attempt))
      include(tasks.get(m.id), m.to)
  }
  return owners
}

function projectBudget(p: Source) {
  const { usage } = p
  const { active, limit, turns, peer } = capacityPreview(p, [])
  const workers = new Map(p.workers.map((w) => [w.id, w]))
  const owner = (id?: string) => {
    const w = id && workers.get(id)
    if (!w) return 'Owner unavailable'
    return w.name + (w.archived ? ' (archived)' : w.queuePaused ? ' (queue paused)' : '')
  }
  // Slots include reservations. A submitted start already has a ledger
  // timestamp, even if the connection has not returned a turn ID yet.
  let connecting = 0
  let unreserved = 0
  if (active !== undefined && usage) {
    for (const row of usage.workers) {
      const run = workers.get(row.worker)?.run
      if (row.startedAt != null || !run?.key || run.turn) continue
      if (row.active) connecting++
      else unreserved++
    }
  }
  const waits = usage?.waits ?? []
  // Usage groups current waits by allowance, even if several owners are
  // waiting. Work roots and synthetic issues only suppress advisories.
  const groups = new Map<string, UsageSnapshot['waits']>()
  const suppressed = new Set<string>()
  for (const wait of waits) {
    if (wait.kind === 'capacity') continue
    const group = groups.get(wait.root) ?? []
    group.push(wait)
    groups.set(wait.root, group)
    suppressed.add(wait.root)
    if (wait.workRoot) suppressed.add(wait.workRoot)
    else if (wait.kind === 'mission' && wait.task) suppressed.add('task:' + wait.task)
  }
  for (const issue of p.issues) {
    if (!issue.closed && issue.kind === 'budget' && issue.id.startsWith('budget:'))
      suppressed.add(issue.id.slice('budget:'.length))
  }

  const names = new Map(missionChoices(p.missions ?? []).map(({ mission, name }) => [mission.id, name]))
  const missions = new Map(uniqueById(usage?.missions ?? []).map((m) => ['mission:' + m.id, m]))
  const roots = new Map(groups.size ? usage?.roots?.map((r) => [r.root, r]) : [])
  const holds = [...groups].map(([key, group]) => {
    const { kind, message, turnLimit } = group[0]
    const mission = missions.get(key)
    const root = roots.get(key)
    let amount: Counter | undefined
    let scope = message ? 'Message' : 'Task'
    let limit = 'Turn limit'
    if (kind === 'mission') {
      scope = 'Mission'
      limit = 'Mission limit'
      if (mission) amount = counter('lifetime turns', mission.total, mission.turnLimit)[0]
    } else if (kind === 'ceiling') {
      scope = limit = 'Assignment ceiling'
      if (root) amount = counter('lifetime turns', root.total, turnLimit)[0]
    } else if (kind === 'peer') {
      limit = 'Peer limit'
      if (root) amount = counter('peer turns', root.peer, peer)[0]
    } else if (root) amount = counter('turns', root.turns, turns)[0]
    return {
      key,
      scope,
      source: mission
        ? names.get(mission.id) || mission.goal
        : [...new Set(group.map((w) => w.worker))].map(owner).join(', '),
      limit,
      counter: amount && amount.used >= amount.cap ? amount : undefined,
    }
  })

  const rows: Watch[] = []
  if (usage?.roots?.length && (turns || peer || usage.ceilings)) {
    for (const row of budgetProgress(p, { ...usage, waits })) {
      const { root, task, message } = row
      if (!row.highlight || suppressed.has(root.root)) continue
      const counters = [
        ...counter('lifetime turns', root.total, row.ceiling),
        ...counter('turns', root.turns, turns),
        ...counter('peer turns', root.peer, peer),
      ]
      if (!counters.length) continue
      rows.push({
        key: root.root,
        source: [task ? 'Task' : message ? 'Message' : '', owner(row.owner?.id), !row.active && 'Pending']
          .filter(Boolean)
          .join(' · '),
        title: task?.title || message?.text || 'Unlinked work',
        counters,
        atLimit: counters.some((c) => c.used >= c.cap),
      })
    }
  }
  if (missions.size) {
    const owners = missionOwners(p)
    for (const [key, m] of missions) {
      const ids = owners.get(m.id)
      const counters = counter('lifetime turns', m.total, m.turnLimit)
      if (!ids || suppressed.has(key) || !counters.length) continue
      rows.push({
        key,
        title: names.get(m.id) || m.goal,
        source: 'Mission · ' + [...ids].map(owner).join(', '),
        counters,
        atLimit: m.total >= m.turnLimit,
      })
    }
  }
  rows.sort((a, b) => Number(b.atLimit) - Number(a.atLimit))
  return { project: p, active, limit, connecting, unreserved, ...capacityWaits([p]), holds, rows }
}

export function budgetOverview(projects: Project[]) {
  const real: Source[] = uniqueById(projects).filter((p) => !p.demo)
  if (!real.some((p) => p.usage)) return []
  // Keep the Usage buttons in project order while counts change.
  return real.map(projectBudget)
}
