import { capacityPreview } from '../missions/capacityPreview.mjs'
import { missionChoices, uniqueById } from '../missions/missionChoices'
import type { MissionProject } from '../missions/plan'
import { messageTaskIds, taskMissions } from '../missions/scope'
import { live } from '../model'
import type { Project } from '../types'
import { budgetProgress, nearLimit } from '../usage/progress.mjs'
import type { UsageSnapshot } from '../usage/Usage'

type Source = MissionProject & { usage?: UsageSnapshot }
type Counter = { label: 'turns' | 'peer turns' | 'lifetime turns'; used: number; cap: number }
type Watch = { key: string; title: string; source: string; counters: Counter[]; atLimit: boolean }

function counter(label: Counter['label'], used: number, cap?: number): Counter[] {
  if (!cap || cap < 1 || !Number.isSafeInteger(cap) || !Number.isSafeInteger(used)) return []
  return used >= cap || nearLimit(used, cap) ? [{ label, used, cap }] : []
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
  const waiting = waits.filter((w) => w.kind === 'capacity').length
  const held = new Set<string>()
  for (const wait of waits) {
    if (wait.kind === 'capacity') continue
    held.add(wait.root)
    if (wait.kind === 'mission' && !wait.workRoot && wait.task) held.add('task:' + wait.task)
  }
  for (const issue of p.issues) {
    if (!issue.closed && issue.kind === 'budget' && issue.id.startsWith('budget:'))
      held.add(issue.id.slice('budget:'.length))
  }

  const rows: Watch[] = []
  if (usage?.roots?.length && (turns || peer)) {
    for (const row of budgetProgress(p, { ...usage, waits })) {
      const { root, task, message } = row
      if (!row.highlight || held.has(root.root)) continue
      const counters = [...counter('turns', root.turns, turns), ...counter('peer turns', root.peer, peer)]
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
  if (usage?.missions?.length) {
    const owners = missionOwners(p)
    const names = new Map(missionChoices(p.missions ?? []).map(({ mission, name }) => [mission.id, name]))
    for (const m of uniqueById(usage.missions)) {
      const key = 'mission:' + m.id
      const ids = owners.get(m.id)
      const counters = counter('lifetime turns', m.total, m.turnLimit)
      if (!ids || held.has(key) || !counters.length) continue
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
  return { project: p, active, limit, connecting, unreserved, waiting, rows }
}

export function budgetOverview(projects: Project[]) {
  const real: Source[] = uniqueById(projects).filter((p) => !p.demo)
  if (!real.some((p) => p.usage)) return []
  // Keep the Usage buttons in project order while counts change.
  return real.map(projectBudget)
}
