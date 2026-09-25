import { accountId } from '../server/accounts/routing.mjs'
import { identifier, timestamp } from '../server/attempt-evidence.mjs'
import { validDeferredId, validDeferredSelection } from '../server/deferred-messages.mjs'
import { handoffClaim } from '../server/handoff-evidence.mjs'
import { canLeaveQueued } from '../server/move-note.mjs'
import { attemptReceipts } from './deferredAttachments'
import { pendingAssignment } from './messageDelivery'
import type { Message, Project, Task } from './types'

type Reviewed = {
  id: string
  message?: Message
  status: 'eligible' | 'received' | 'acted' | 'dismissed' | 'withdrawn' | 'held' | 'unknown'
}

// Resolve Relay IDs once per snapshot lookup, including collisions with other
// tasks and message turns. A native turn ID isn't unique across accounts.
function lookup(p: Project, to: string) {
  if (
    p.demo ||
    p.activityStale ||
    p.storageHold ||
    !identifier(p.id) ||
    ![p.workers, p.tasks, p.messages].every(Array.isArray) ||
    p.workers.some((w) => !w) ||
    p.tasks.some((t) => !t) ||
    p.messages.some((m) => !m)
  )
    return
  const receipts = attemptReceipts(p)
  const recipient = receipts.worker(to)
  if (
    !recipient ||
    recipient.archived ||
    recipient.threadAccountMismatch ||
    !identifier(to) ||
    !identifier(accountId(recipient))
  )
    return
  function pending(task: Task) {
    const note = task.moveNote
    const history = task.attempts
    const run = recipient?.run
    if (
      !note ||
      !identifier(task.id) ||
      task.worker !== to ||
      note.worker !== to ||
      task.planOnly ||
      !['queued', 'waiting', 'blocked', 'working', 'failed', 'interrupted'].includes(task.status) ||
      (task.status === 'working' && (run?.task !== task.id || run.turn)) ||
      !Array.isArray(history) ||
      !history.length ||
      !canLeaveQueued(task) ||
      (note.skipDeferred === undefined
        ? !validDeferredSelection(note.onlyDeferred)
        : note.skipDeferred !== true || note.onlyDeferred !== undefined)
    )
      return
    const prior = receipts.run(note.attempt)
    if (prior?.task !== task) return
    const { attempt: source, index } = prior
    if (
      !source ||
      source.worker === to ||
      !timestamp(source.startedAt) ||
      (source.endedAt != null && (!timestamp(source.endedAt) || source.endedAt < source.startedAt))
    )
      return
    // A failed bind can intervene without consuming the pending choice.
    for (const a of history.slice(index)) {
      const worker = receipts.worker(a.worker)
      if (
        !worker ||
        worker.threadAccountMismatch ||
        ![a.id, a.worker, accountId(a)].every(identifier) ||
        receipts.run(a.id)?.attempt !== a ||
        !['failed', 'interrupted'].includes(a.status) ||
        ('planning' in a && a.planning) ||
        ((a === source || a.accountId !== undefined) && accountId(a) !== accountId(worker)) ||
        (a !== source && (a.worker !== to || a.turn || a.moveNote || a.deferred?.length))
      )
        return
    }
    return note
  }

  function status(m: Message): Reviewed['status'] {
    if (
      !validDeferredId(m.id) ||
      receipts.message(m.id) !== m ||
      m.to !== to ||
      m.defer !== true ||
      !['message', 'handoff'].includes(m.kind) ||
      m.replyTo != null ||
      ('resume' in m && m.resume != null) ||
      m.attempts?.length ||
      !timestamp(m.at) ||
      typeof m.text !== 'string' ||
      !m.text.trim() ||
      (m.from == null
        ? m.createdByUser === false
        : !identifier(m.from) || m.from === to || !receipts.worker(m.from)) ||
      (m.failed != null && typeof m.failed !== 'boolean') ||
      (m.dismissed != null && typeof m.dismissed !== 'boolean')
    )
      return 'unknown'
    const claim = handoffClaim(p, m)
    if (
      claim.ambiguous ||
      (claim.task && !identifier(claim.task.id)) ||
      (m.reservedFor != null && (claim.task?.id !== m.reservedFor || claim.task.status === 'cancelled')) ||
      (m.deliveryHold != null && !(m.deliveryHold === 'cancelled' && claim.task?.status === 'cancelled'))
    )
      return 'unknown'
    if (m.attempt != null) {
      const receipt = receipts.lookup(m.id)
      if (!receipt || (claim.task && receipt.task !== claim.task)) return 'unknown'
    }
    if (m.state !== 'sent') {
      if (!m.attempt || m.dismissed || m.receivedAt == null) return 'unknown'
      if (m.state === 'acted' && m.actedAt != null && timestamp(m.actedAt) && m.actedAt >= m.receivedAt)
        return 'acted'
      return m.state === 'received' && m.actedAt == null ? 'received' : 'unknown'
    }
    if (m.receivedAt != null || m.actedAt != null) return 'unknown'
    if (m.withdrawnAt != null)
      return timestamp(m.withdrawnAt) && m.withdrawnAt >= m.at ? 'withdrawn' : 'unknown'
    if (m.dismissed) return 'dismissed'
    return claim.task || m.attempt || m.failed ? 'held' : 'eligible'
  }
  return { pending, status, message: receipts.message }
}

export function reviewedMessages(p: Project, task: Task): Reviewed[] | undefined {
  if (!task.moveNote?.onlyDeferred) return
  const view = lookup(p, task.worker)
  if (!view || !view.pending(task)) return
  return task.moveNote.onlyDeferred.map((id) => {
    const message = view.message(id)
    const status = message ? view.status(message) : 'unknown'
    return status === 'unknown' ? { id, status } : { id, status, message }
  })
}

export function pendingFilters(
  p: Project,
  message: Message,
): Array<{ task: Task; included: boolean }> | undefined {
  if (!pendingAssignment(message)) return
  const view = lookup(p, message.to)
  if (!view || view.status(message) !== 'eligible') return
  const filters = []
  for (const task of p.tasks) {
    const note = task.moveNote
    if (
      !note ||
      (task.worker !== message.to && note.worker !== message.to) ||
      (note.skipDeferred === undefined && note.onlyDeferred === undefined)
    )
      continue
    if (!view.pending(task)) return
    filters.push({ task, included: note.onlyDeferred?.includes(message.id) ?? false })
  }
  return filters
}
