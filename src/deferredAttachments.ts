import { identifier, timestamp } from '../server/attempt-evidence.mjs'
import { uniqueById } from './records'
import type { Attempt, Project, Task } from './types'

type Run = { task: Task; attempt: Attempt }

// The same deferred ID can be reserved again after a lost turn/start.
// Only the message's current Relay attempt can own its receipt. Native
// turn IDs can repeat across accounts and are never lookup keys.
export function deferredAttachments(p: Project) {
  const messages = new Map(uniqueById(p.messages).map((m) => [m.id, m]))
  const workers = new Map(uniqueById(p.workers).map((w) => [w.id, w]))
  const tasks = new Set(uniqueById(p.tasks))
  const runs = new Map<string, Run | undefined>()
  for (const task of p.tasks) {
    for (const attempt of task.attempts ?? []) {
      const eligible = tasks.has(task) && !runs.has(attempt.id)
      runs.set(attempt.id, eligible ? { task, attempt } : undefined)
    }
  }
  for (const message of p.messages ?? []) {
    for (const attempt of message.attempts ?? []) runs.delete(attempt.id)
  }

  return (id: string) => {
    const m = messages.get(id)
    if (
      !m ||
      !identifier(id) ||
      m.defer !== true ||
      !m.attempt ||
      !['message', 'handoff'].includes(m.kind) ||
      m.replyTo != null ||
      ('resume' in m && m.resume != null) ||
      m.withdrawnAt != null ||
      m.attempts?.length ||
      typeof m.text !== 'string' ||
      !m.text.trim() ||
      (m.from != null && (!identifier(m.from) || !workers.has(m.from) || m.from === m.to))
    )
      return
    const run = runs.get(m.attempt)
    const recipient = workers.get(m.to)
    if (!run || !recipient) return
    const { task, attempt } = run
    const { accountId = 'default' } = recipient
    const { accountId: dispatched = 'default' } = attempt
    if (
      ![task.id, attempt.id, m.to, accountId].every(identifier) ||
      task.planOnly ||
      ('planning' in attempt && attempt.planning) ||
      attempt.worker !== m.to ||
      dispatched !== accountId ||
      !Array.isArray(attempt.deferred) ||
      attempt.deferred.filter((key) => key === id).length !== 1 ||
      (attempt.deliveries != null &&
        (!Array.isArray(attempt.deliveries) || attempt.deliveries.includes(id))) ||
      !timestamp(m.at) ||
      !timestamp(attempt.startedAt) ||
      m.at > attempt.startedAt
    )
      return

    // Reservation is durable before the provider accepts a turn. A failure
    // after the receipt does not undo delivery, and an ack may come later.
    if (m.state === 'sent') return { task, attempt, message: m, confirmed: false }
    const received = m.receivedAt
    if (
      !['received', 'acted'].includes(m.state) ||
      !identifier(attempt.turn) ||
      received == null ||
      !timestamp(received) ||
      received < attempt.startedAt ||
      (attempt.endedAt != null && (!timestamp(attempt.endedAt) || received > attempt.endedAt))
    )
      return
    return { task, attempt, message: m, confirmed: true }
  }
}
