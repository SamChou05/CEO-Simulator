import { humanMessage } from '../../server/message-source.mjs'
import type { activityLabels } from './activityLabels'
import { peerLabels } from '../peerLabels'
import { workGate, gateAction } from '../attention/workGate.mjs'
import { isPermission } from '../attention/signals.mjs'
import { deliveryLabel, type DeliveryHold } from '../messageDelivery'
import { messageLinks, messageCaption, messageSearch } from '../messageExchange'
import type { runSelection } from '../missions/runSelection'
import { messageTaskIds } from '../missions/scope'
import { taskMissionNames } from '../missions/taskMissionNames'
import { label, live, statuses } from '../model'
import type { Log, Message, Project, Task, Worker } from '../types'
import { orderedTasks, subtaskProgress, taskContext } from './tasks'

type Filters = {
  matchesStar?: (p: Project, m: Message) => boolean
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

type Review = {
  p: Project
  key: string
  prerequisite: Task
  issue: Project['issues'][number]
  action: ReturnType<typeof gateAction>
  affected: Set<Task>
}

export function taskRows(projects: Project[], filters: Filters) {
  return taskResults(projects, filters).rows
}

export function taskResults(projects: Project[], { query, filter, matchesAgent, selectedRuns }: Filters) {
  const matches = matchQuery(query)
  const status = ['All', 'Open', 'Needs action'].includes(filter) ? undefined : filter.toLowerCase()
  const rows: TaskRow[] = []
  const external = new Map<string, Review>()
  const direct = new Set<string>()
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
      const match = matches(
        t.title,
        t.files,
        t.context,
        t.expected,
        label(p, t.worker),
        mission,
        p.name,
        t.status,
        statuses[t.status],
      )
      // Keep direct tasks scoped to the selected missions. Other assignments
      // can block several selected stages or share a single budget request.
      const scoped = selected && filter === 'Needs action'
      const gate = scoped
        ? workGate(p, t, (candidate) => {
            if (selected.tasks.has(candidate.task)) return
            const prerequisite = tasks.byId.get(candidate.task)
            if (!prerequisite) return
            const { issue } = candidate
            const action = gateAction(p, candidate)
            if (
              !match &&
              !matches(action.label, action.hint, issue.title, issue.reason, label(p, issue.worker))
            )
              return
            const key = JSON.stringify([p.id, issue.id])
            const review = external.get(key) ?? {
              p,
              key,
              prerequisite,
              issue,
              action,
              affected: new Set<Task>(),
            }
            review.affected.add(t)
            external.set(key, review)
          })
        : tasks.gateFor(t)
      if (filter === 'Needs action' && !gate?.direct) continue
      const detail = tasks.waitingOn(t, gate) || subtaskProgress(tasks.children.get(t.id)) || t.files
      if (!match && !matches(detail, gate?.issue.title, gate?.issue.reason)) continue
      if (scoped && gate?.direct) direct.add(JSON.stringify([p.id, gate.issue.id]))
      const child = !!t.parent && tasks.byId.has(t.parent)
      rows.push({ p, t, mission, child, detail })
    }
  }
  const reviews = [...external.values()]
    .filter(({ key }) => !direct.has(key))
    .sort((a, b) => Number(isPermission(b.issue)) - Number(isPermission(a.issue)) || a.issue.at - b.issue.at)
  return { rows, reviews }
}

// Include archived agents in the display roster before filtering. Keep the
// original project for receipt navigation, even when the picker needs labels.
export function messageRosters(projects: Project[]) {
  const index = new Map<Project, ReturnType<typeof peerLabels>>()
  const choices = projects.map((p) => {
    const peers = peerLabels(p.workers)
    index.set(p, peers)
    return { ...p, workers: peers.choices }
  })
  return { choices, find: (p: Project, id?: string) => index.get(p)?.worker(id) }
}

export function messageRows(
  projects: Project[],
  { query, filter, matchesAgent, selectedRuns, matchesStar }: Filters,
  rosters = messageRosters(projects),
) {
  const matches = matchQuery(query)
  const kind = ['All', 'Awaiting action', 'Starred'].includes(filter) ? undefined : filter.toLowerCase()
  const rows: {
    p: Project
    m: Message
    from: string
    to: string
    sender?: Worker
    human: boolean
    hold?: DeliveryHold
    mission?: string
    caption: string
    preview?: string
  }[] = []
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
      if (filter === 'Starred' && !matchesStar?.(p, m)) continue
      const mission = names.get(sources?.get(m.id) ?? '')
      const links = lookup(m)
      if (!links) continue
      const sender = rosters.find(p, m.from)
      const human = humanMessage(m)
      const from = sender?.name ?? (human ? 'You' : 'Unavailable sender')
      const to = rosters.find(p, m.to)?.name ?? 'Unavailable recipient'
      const caption = messageCaption(m, links)
      const match = term ? messageSearch(m, links, [term]) : undefined
      if (
        match &&
        !match.preview &&
        !matches(from, to, ...match.source, mission, deliveryLabel(m, links.hold), caption)
      )
        continue
      rows.push({
        p,
        m,
        from,
        to,
        sender,
        human,
        hold: links.hold,
        mission,
        caption,
        preview: match?.preview,
      })
    }
  }
  return rows.sort((a, b) => b.m.at - a.m.at)
}

function activityKinds(filter: string) {
  if (filter === 'All') return
  if (filter === 'Communication') return ['handoff', 'message', 'question']
  if (filter === 'Brief lookups') return ['lookup']
  if (filter === 'Decisions') return ['decision', 'issue']
  return ['task', 'worker', 'command', 'file', 'reply', 'steer']
}

export function activityRows(
  projects: Project[],
  { query, filter, matchesAgent }: Filters,
  history: Record<string, Log[]>,
  labels?: ReturnType<typeof activityLabels>,
) {
  const matches = matchQuery(query)
  const kinds = activityKinds(filter)
  const rows: { p: Project; e: Log }[] = []
  for (const p of projects) {
    // History replaces a duplicate ID in place. Equal timestamps preserve
    // the supplied project order, then insertion order within each project.
    const events = new Map<string, Log>()
    const recent = new Set<string>()
    const historicalStarts = new Map<string, string>()
    const ambiguous = new Set<string>()
    for (const e of p.events) {
      events.set(e.id, e)
      recent.add(e.id)
    }
    for (const e of history[p.id] ?? []) {
      // A damaged row must not hide the rest of the project. Keep the raw
      // history for lookup validation, including conflicting IDs.
      if (
        typeof e?.id !== 'string' ||
        !e.id ||
        typeof e.kind !== 'string' ||
        (e.text != null && typeof e.text !== 'string') ||
        !Number.isFinite(e.at)
      )
        continue
      // A cached lookup must not replace a live receipt with a legacy
      // shortcut to the current brief, or displace another kind of event.
      const current = events.get(e.id)
      // Outside the live window neither copy can settle a disputed start.
      // Exclude only ambiguous links, without changing raw receipt history.
      if (!recent.has(e.id)) {
        if (current && (current.startedAttempt || e.startedAttempt)) ambiguous.add(e.id)
        if (e.kind === 'task' && e.startedAttempt) {
          const previous = historicalStarts.get(e.startedAttempt)
          if (previous) {
            ambiguous.add(previous)
            ambiguous.add(e.id)
          }
          historicalStarts.set(e.startedAttempt, e.id)
        }
      }
      if (current && (current.kind === 'lookup' || e.kind === 'lookup')) continue
      // A stale history row must not redirect a live assignment to a
      // different mission, nor turn an unrelated event into a task link.
      if (
        current &&
        (current.kind === 'task' || e.kind === 'task') &&
        (current.ref || e.ref) &&
        (current.kind !== e.kind ||
          current.ref !== e.ref ||
          current.worker !== e.worker ||
          current.startedAttempt !== e.startedAttempt ||
          (current.startedAttempt && current.at !== e.at))
      )
        continue
      events.set(e.id, e)
    }
    for (const e of events.values()) {
      if (ambiguous.has(e.id)) continue
      if (kinds && !kinds.includes(e.kind)) continue
      if (!matchesAgent(p, e.worker)) continue
      if (
        query &&
        !matches(
          labels?.worker(p, e.worker) ?? label(p, e.worker),
          e.kind,
          e.text,
          e.detail,
          labels?.project(p)?.display,
          labels?.assignment(p, e),
        )
      )
        continue
      rows.push({ p, e })
    }
  }
  return rows.sort((a, b) => b.e.at - a.e.at)
}
