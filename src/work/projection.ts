import { deliveryLabel } from '../messageDelivery'
import { messageLinks, messageCaption, messageSearch } from '../messageExchange'
import type { runSelection } from '../missions/runSelection'
import { messageTaskIds } from '../missions/scope'
import { taskMissionNames } from '../missions/taskMissionNames'
import { label, live } from '../model'
import type { Log, Message, Project, Task } from '../types'
import { orderedTasks, subtaskProgress, taskContext } from './tasks'

type Filters = {
  query: string
  filter: string
  matchesAgent: (p: Project, ...ids: (string | undefined)[]) => boolean
  selectedRuns?: ReturnType<typeof runSelection>
}

export function matchQuery(query: string) {
  const phrase = query.toLowerCase().trim()
  return (...terms: (string | undefined)[]) => !phrase || terms.join(' ').toLowerCase().includes(phrase)
}

export type TaskRow = { p: Project; t: Task; mission?: string; child: boolean; detail?: string }

export function taskRows(projects: Project[], { query, filter, matchesAgent, selectedRuns }: Filters) {
  const matches = matchQuery(query)
  const status = ['All', 'Open', 'Needs action'].includes(filter) ? undefined : filter.toLowerCase()
  const rows: TaskRow[] = []
  for (const p of projects) {
    const selected = selectedRuns?.get(p.id)
    if (selectedRuns && !selected) continue
    const missions = taskMissionNames(p)
    const tasks = taskContext(p)
    for (const t of orderedTasks(tasks)) {
      if (selected && !selected.tasks.has(t.id)) continue
      if (!matchesAgent(p, t.worker)) continue
      if (status !== undefined && t.status !== status) continue
      if (filter === 'Open' && !live(t)) continue
      const mission = missions.get(t.id)
      if (query && !matches(t.title, t.files, t.context, t.expected, label(p, t.worker), mission)) continue
      const gate = tasks.gateFor(t)
      if (filter === 'Needs action' && !gate?.direct) continue
      const child = !!t.parent && tasks.byId.has(t.parent)
      const detail = tasks.waitingOn(t, gate) || subtaskProgress(tasks.children.get(t.id)) || t.files
      rows.push({ p, t, mission, child, detail })
    }
  }
  return rows
}

export function messageRows(projects: Project[], { query, filter, matchesAgent, selectedRuns }: Filters) {
  const matches = matchQuery(query)
  const kind = ['All', 'Awaiting action'].includes(filter) ? undefined : filter.toLowerCase()
  const rows: { p: Project; m: Message; mission?: string; caption: string; preview?: string }[] = []
  const term = query.trim().toLowerCase()
  for (const p of projects) {
    const selected = selectedRuns?.get(p.id)
    if (selectedRuns && !selected) continue
    const names = taskMissionNames(p)
    const lookup = messageLinks(p)
    const sources = names.size ? messageTaskIds(p.messages) : undefined
    for (const m of p.messages) {
      if (selected && !selected.messages.has(m.id)) continue
      if (!matchesAgent(p, m.to, m.from)) continue
      if (kind !== undefined && m.kind + 's' !== kind) continue
      if (filter === 'Awaiting action' && (m.state === 'acted' || m.dismissed)) continue
      const mission = names.get(sources?.get(m.id) ?? '')
      const links = lookup(m)
      if (!links) continue
      const caption = messageCaption(m, links)
      const match = term ? messageSearch(m, links, [term]) : undefined
      if (
        match &&
        !match.preview &&
        !matches(label(p, m.from), label(p, m.to), ...match.source, mission, deliveryLabel(m), caption)
      )
        continue
      rows.push({ p, m, mission, caption, preview: match?.preview })
    }
  }
  return rows.sort((a, b) => b.m.at - a.m.at)
}

function activityKinds(filter: string) {
  if (filter === 'All') return
  if (filter === 'Communication') return ['handoff', 'message', 'question']
  if (filter === 'Decisions') return ['decision', 'issue']
  return ['task', 'worker', 'command', 'file', 'reply', 'steer']
}

export function activityRows(
  projects: Project[],
  { query, filter, matchesAgent }: Filters,
  history: Record<string, Log[]>,
) {
  const matches = matchQuery(query)
  const kinds = activityKinds(filter)
  const rows: { p: Project; e: Log }[] = []
  for (const p of projects) {
    // History replaces a duplicate ID in place. Equal timestamps preserve
    // the supplied project order, then insertion order within each project.
    const events = new Map<string, Log>()
    for (const e of p.events) events.set(e.id, e)
    for (const e of history[p.id] ?? []) events.set(e.id, e)
    for (const e of events.values()) {
      if (kinds && !kinds.includes(e.kind)) continue
      if (!matchesAgent(p, e.worker)) continue
      if (query && !matches(label(p, e.worker), e.kind, e.text, e.detail)) continue
      rows.push({ p, e })
    }
  }
  return rows.sort((a, b) => b.e.at - a.e.at)
}
