import { unsentQuestion } from '../../server/message-source.mjs'
import { correspondence } from '../details/correspondence'
import { leadReports } from '../details/leadReports'
import { holdsQuestion } from '../details/StopReview'
import { deliveryLabel, effortHoldsDelivery } from '../messageDelivery'
import { messageLinks } from '../messageExchange'
import { unique, uniqueById } from '../records'
import type { Message, Task } from '../types'
import type { MissionProject } from './plan'
import { messageTaskIds, taskMissions } from './scope'

type Entry = { message: Message; from: string; to: string; receipt: string; kind: string }
type Group = {
  task: Task
  owner: string
  entries: Entry[]
  reports?: ReturnType<typeof leadReports>
}

// Resolve the recorded task root first. A reply may also name a different
// assignment on its sender, and the same worker can participate in many runs.
export function missionConversation(p: MissionProject, run: string) {
  const groups = new Map<string, Group>()
  const stages = unique(p.missions ?? [], run)?.steps
  if (!Array.isArray(stages)) return groups
  const tasks = uniqueById(p.tasks)
  const claims = taskMissions(p)
  const workers = new Map(uniqueById(p.workers).map((w) => [w.id, w]))
  const names = new Set<string>()
  const repeated = new Set<string>()
  for (const worker of workers.values()) {
    const name = worker.name.toLowerCase()
    if (names.has(name)) repeated.add(name)
    names.add(name)
  }
  function label(id: string) {
    const w = workers.get(id)
    if (!w) return 'Agent unavailable'
    return (
      w.name +
      (repeated.has(w.name.toLowerCase()) ? ' (' + w.id + ')' : '') +
      (w.archived ? ' (archived)' : '')
    )
  }
  const roots = new Set(stages.map((s) => s.task))
  const members = tasks.filter((t) => claims.get(t.id)?.id === run)
  const byId = new Map(members.map((t) => [t.id, t]))
  const parents = new Set(members.map((t) => t.parent))
  for (const task of members) {
    if (!roots.has(task.id) || task.parent || stages.filter((s) => s.task === task.id).length !== 1) continue
    const group: Group = { task, owner: label(task.worker), entries: [] }
    if (parents.has(task.id)) {
      const reports = leadReports(p, task)
      // Conflicting claims on a delegate cannot contribute reports to either run.
      if (reports.rows.every((r) => byId.has(r.task.id))) group.reports = reports
    }
    groups.set(task.id, group)
  }
  function stage(id?: string) {
    const seen = new Set<string>()
    while (id && !seen.has(id)) {
      const group = groups.get(id)
      if (group) return group
      seen.add(id)
      id = byId.get(id)?.parent
    }
  }
  const origins = messageTaskIds(p.messages)
  const links = messageLinks(p)
  const indexed = new Map<string, Entry>()
  // Reuse task-level receipt and pairing rules. Only expand tasks that
  // actually authored correspondence, including delegated work.
  const sources = new Set(p.messages.filter((m) => stage(origins.get(m.id))).map((m) => m.task))
  for (const task of members) {
    if (!sources.has(task.id)) continue
    for (const rows of correspondence(p, task)) {
      for (const [i, row] of rows.entries()) {
        const m = row.message
        const kind = m.kind === 'question' ? 'Question' : m.kind === 'handoff' ? 'Handoff' : 'Message'
        indexed.set(m.id, { ...row, kind: i ? (kind === 'Handoff' ? 'Handoff reply' : 'Reply') : kind })
      }
    }
  }
  for (const m of p.messages) {
    const group = stage(origins.get(m.id))
    if (!group || (m.missionQuestion && m.missionQuestion !== run)) continue
    // Dedicated message turns can inherit a mission root without an
    // active sender task. Keep these receipts in the same conversation.
    const pair = links(m)
    if (!pair) continue
    const entry = indexed.get(m.id) ?? {
      message: m,
      from: m.from ? (m.createdByUser ? 'You for ' : '') + label(m.from) : 'You',
      to: label(m.to),
      kind:
        m.kind === 'handoff'
          ? 'Handoff'
          : pair.reply === m
            ? 'Reply'
            : m.kind === 'question'
              ? 'Question'
              : 'Message',
      receipt: deliveryLabel(m) + (pair.paused ? ' · Queue paused' : ''),
    }
    if (m.missionQuestion && !m.dismissed && !m.failed && m.state === 'acted') entry.receipt = 'Answered'
    if (m.state === 'sent' && !m.dismissed && !m.failed) {
      const sender = m.from && workers.get(m.from)?.run
      const held = sender && sender.stop && sender.task === m.task && unsentQuestion(p, m)
      if (
        held ||
        p.issues.some(
          (i) =>
            holdsQuestion(p, i, m) ||
            effortHoldsDelivery(i, m) ||
            (!i.closed && i.kind === 'exchange' && i.deliveries?.includes(m.id)),
        )
      )
        entry.receipt = 'On hold'
    }
    group.entries.push(entry)
  }
  for (const group of groups.values()) group.entries.sort((a, b) => b.message.at - a.message.at)
  return groups
}
