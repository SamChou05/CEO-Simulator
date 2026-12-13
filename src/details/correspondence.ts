import { deferredAttachments } from '../deferredAttachments'
import { deliveryLabel, deliveryState } from '../messageDelivery'
import { messageLinks } from '../messageExchange'
import type { Attempt, Message, Project, Task, Worker } from '../types'

// These fields survive projection. Only a question records the sender run.
// The mutable delivery attempt belongs to the recipient, even on a retry.
type RecordMessage = Message & { senderAttempt?: string; resume?: string }
type Run = { attempt: Attempt; number: number }

function taskRuns(p: Project, task: Task) {
  const runs = new Map<string, Run | undefined>()
  task.attempts?.forEach((attempt, i) => {
    if (typeof attempt.id === 'string' && attempt.id.trim())
      runs.set(attempt.id, runs.has(attempt.id) ? undefined : { attempt, number: i + 1 })
  })
  // A dedicated message turn is never an assignment, even if a damaged
  // snapshot reused the same ID for both attempts.
  if (runs.size) {
    for (const row of p.tasks) if (row !== task) for (const a of row.attempts ?? []) runs.delete(a.id)
    for (const row of p.messages) for (const a of row.attempts ?? []) runs.delete(a.id)
  }
  return runs
}

function participants(workers: Worker[]) {
  const agents = new Map<string, Worker | undefined>()
  const names = new Map<string, number>()
  for (const w of workers) {
    agents.set(w.id, agents.has(w.id) ? undefined : w)
    names.set(w.name, (names.get(w.name) ?? 0) + 1)
  }
  const name = (id: string) => {
    const worker = agents.get(id)
    if (!worker?.name) return 'Agent unavailable'
    const suffix = (names.get(worker.name) ?? 0) > 1 ? ' (' + id + ')' : ''
    return worker.name + suffix + (worker.archived ? ' (archived)' : '')
  }
  return { agents, name }
}

export type CorrespondenceRow = {
  message: Message
  from: string
  to: string
  receipt: string
  source: string
}

export function correspondence(p: Project, task: Task, lookup = messageLinks(p)) {
  const groups: CorrespondenceRow[][] = []
  if (!p.messages.length || !task.id?.trim()) return groups
  const [match, duplicate] = p.tasks.filter((t) => t.id === task.id)
  if (match !== task || duplicate) return groups
  const runs = taskRuns(p, task)
  const { agents, name } = participants(p.workers)
  const references = new Set(p.messages.map((m) => m.replyTo))
  const seen = new Set<string>()
  let attachments: ReturnType<typeof deferredAttachments> | undefined

  function receivedBy(m: RecordMessage) {
    const run = m.attempt && runs.get(m.attempt)
    if (!run || run.attempt.worker !== m.to || !agents.get(m.to)) return
    if (m.resume && (!m.replyTo || m.resume !== task.id)) return
    const source = 'To run ' + run.number
    if (!m.defer) return source
    // A reservation can outlive a failed start. Only the current attempt
    // owns the message, and its receipt may still be unconfirmed.
    attachments ??= deferredAttachments(p)
    const link = attachments(m.id)
    if (link?.message !== m || link.task !== task || link.attempt !== run.attempt) return
    return link.confirmed ? source : source + ' · Delivery unconfirmed'
  }

  function provenance(m: RecordMessage, paired: boolean) {
    if ((m.replyTo || m.resume) && !paired) return 'Question unverified'
    if (!paired && m.kind === 'question' && references.has(m.id)) return 'Reply unverified'
    if (m.task === task.id) {
      if (m.kind !== 'question') return 'From this task'
      if (!m.senderAttempt) return 'Run not recorded'
      const run = runs.get(m.senderAttempt)
      return run && run.attempt.worker === m.from && agents.get(m.from)
        ? 'Asked on run ' + run.number
        : 'Run unverified'
    }
    const destination = receivedBy(m)
    if (destination) return destination
    if (m.attempt && m.resume === task.id) return 'Run unverified'
    return m.kind === 'question' ? 'Answered here' : 'Reply to this task'
  }

  // A task can own either side of a verified exchange. Do not widen its
  // scope using the assignee's other work, descendants or a shared budget.
  for (const m of p.messages) {
    if (seen.has(m.id) || (m.task !== task.id && !receivedBy(m))) continue
    const links = lookup(m)
    if (!links) continue
    const rows = links.question && links.reply ? [links.question, links.reply] : [m]
    const paired = rows.length === 2
    if (m.replyTo && !paired && m.task !== task.id) continue
    groups.push(
      rows.map((message) => {
        seen.add(message.id)
        const from = message.from ? name(message.from) : 'You'
        const paused = links.paused && (!paired || message === links.reply)
        const status =
          message.kind === 'question' && deliveryState(message) === 'acted'
            ? 'Answered'
            : deliveryLabel(message, message === links.reply ? links.replyHold : links.hold, links.inbox)
        return {
          message,
          from: message.createdByUser && message.from ? 'You for ' + from : from,
          to: name(message.to),
          receipt: paused ? status + ' · Queue paused' : status,
          source: provenance(message, paired),
        }
      }),
    )
  }
  // The question becomes acted when the answer is written. The reply
  // remains open until the recipient acts or the delivery is dismissed.
  return groups.sort(
    (a, b) => Number(isOpen(b)) - Number(isOpen(a)) || b.at(-1)!.message.at - a.at(-1)!.message.at,
  )
}

export function isOpen(group: CorrespondenceRow[]) {
  return !['acted', 'dismissed', 'withdrawn'].includes(deliveryState(group.at(-1)!.message))
}
