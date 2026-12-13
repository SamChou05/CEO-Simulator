import { accountId, attemptAccount } from '../server/accounts/routing.mjs'
import { identifier, timestamp } from '../server/attempt-evidence.mjs'
import { validDeferredId, validDeferredSelection } from '../server/deferred-messages.mjs'
import { handoffClaim } from '../server/handoff-evidence.mjs'
import { humanMessage } from '../server/message-source.mjs'
import { canLeaveQueued } from '../server/move-note.mjs'
import { validResultFilter } from '../server/result-filter.mjs'
import { uniqueById } from './records'
import { attemptReceipts, type MoveInfo } from './deferredAttachments'
import { pendingAssignment } from './messageDelivery'
import type { Attempt, Message, Project, Task } from './types'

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
  let assignments: Set<Task> | undefined
  function pending(task: Task) {
    const note = task.moveNote
    const history = task.attempts
    const run = recipient?.run
    if (
      !identifier(task.id) ||
      task.worker !== to ||
      task.planOnly ||
      !['queued', 'waiting', 'blocked', 'working', 'failed', 'interrupted'].includes(task.status) ||
      (task.status === 'working' && (run?.task !== task.id || run.turn))
    )
      return
    // A result arrives as a new assignment. There is no source attempt in
    // this project. Only failed pre-submission binds may precede this choice.
    const filter = task.resultFilter
    if (filter !== undefined) {
      if (
        !filter ||
        note !== undefined ||
        filter.worker !== to ||
        !validResultFilter(task, filter) ||
        (history !== undefined && !Array.isArray(history))
      )
        return
      assignments ??= new Set(uniqueById(p.tasks))
      if (!assignments.has(task)) return
      for (const a of history ?? []) {
        if (
          !a ||
          !identifier(a.id) ||
          receipts.run(a.id)?.attempt !== a ||
          a.worker !== to ||
          (a.accountId !== undefined && accountId(a) !== accountId(recipient)) ||
          !timestamp(a.startedAt) ||
          (a.endedAt !== undefined && (!timestamp(a.endedAt) || a.endedAt < a.startedAt)) ||
          !['failed', 'interrupted'].includes(a.status) ||
          ('planning' in a && a.planning) ||
          a.turn !== undefined ||
          a.moveNote !== undefined ||
          a.resultFilter !== undefined ||
          a.skippedDeferred !== undefined ||
          a.deferred !== undefined ||
          a.deliveries !== undefined
        )
          return
      }
      return filter
    }
    if (
      !note ||
      note.worker !== to ||
      !Array.isArray(history) ||
      !history.at(-1) ||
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

  return { pending, status: deliveryStatus(p, to, receipts), message: receipts.message }
}

type Receipts = ReturnType<typeof attemptReceipts>

// Pending selections and historical omissions both describe the current
// message receipt. Only its own recorded attempt can establish delivery.
function deliveryStatus(p: Project, to: string, receipts: Receipts) {
  return function status(m: Message): Reviewed['status'] {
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
}

// The selected IDs belong to the dispatch. A separate, current receipt can
// establish delivery elsewhere, never why this run omitted a selection.
export function omittedMessages(p: Project, receipts: Receipts) {
  const disputed = new Set<string>()
  const claims = new Map<string, Attempt | undefined>()
  let indexed = false

  function matches(run: Attempt) {
    const worker = receipts.worker(run.worker)
    return (
      worker &&
      !worker.threadAccountMismatch &&
      attemptAccount(run, worker) &&
      (run.provider === undefined || run.provider === (worker.provider ?? 'codex'))
    )
  }

  // Check contradictory confirmed deliveries once per history. A reservation
  // without a turn may legitimately be retried on a different assignment.
  function indexClaims() {
    for (const records of [p.tasks, p.messages ?? []]) {
      for (const row of records)
        for (const run of row.attempts ?? []) {
          if (!run.turn) continue
          if (!matches(run) || !identifier(run.id)) disputed.add(run.turn)
          if (Array.isArray(run.deferred)) {
            for (const id of run.deferred) claims.set(id, claims.has(id) ? undefined : run)
          }
          if (Array.isArray(run.deliveries)) for (const id of run.deliveries) claims.set(id, undefined)
        }
    }
    indexed = true
  }

  function receiptKey(task: Task, a: Attempt, message: Message) {
    const other = message.attempt && receipts.confirmed(message.attempt)
    if (
      !other ||
      other.task === task ||
      message.failed ||
      !other.attempt.turn ||
      disputed.has(other.attempt.turn) ||
      claims.get(message.id) !== other.attempt
    )
      return
    const b = other.attempt
    // Either run may have happened first, but the same worker cannot overlap.
    if ((b.endedAt ?? Infinity) > a.startedAt && (a.endedAt ?? Infinity) > b.startedAt) return
    if (b.deferredAuthors !== undefined) {
      if (!Array.isArray(b.deferredAuthors) || b.deferredAuthors.length > 8) return
      const saved = b.deferredAuthors.filter((row) => row?.message === message.id)
      if (message.from ? saved.length !== 1 || saved[0].from !== message.from : saved.length) return
    }
    return JSON.stringify([
      p.id,
      [task.id, a.id, a.worker, accountId(a), a.turn],
      [message.id, message.at, message.from],
      [other.task.id, b.id, b.turn],
    ])
  }

  return (attempt: Attempt, move: MoveInfo) => {
    if (!move.valid || !move.queue) return
    const selected = attempt.resultFilter?.onlyDeferred ?? attempt.moveNote?.onlyDeferred
    if (!selected || selected.length === attempt.deferred?.length) return
    const run = receipts.confirmed(attempt.id)
    if (run && !indexed) indexClaims()
    const current =
      run?.attempt === attempt &&
      !p.activityStale &&
      !p.storageHold &&
      identifier(p.id) &&
      attempt.turn &&
      !disputed.has(attempt.turn) &&
      (attempt.endedAt === undefined ||
        (timestamp(attempt.endedAt) && attempt.endedAt >= attempt.startedAt)) &&
      (receipts.worker(attempt.worker)?.provider ?? 'codex') === 'codex' &&
      (!move.source || matches(move.source))
    const cutoff = attempt.resultFilter ? (run?.task.handoff?.at ?? 0) : attempt.startedAt
    const status = deliveryStatus(p, attempt.worker, receipts)
    return selected.flatMap((id, index) => {
      if (attempt.deferred?.includes(id)) return []
      const message = current && receipts.message(id)
      const known =
        message &&
        timestamp(cutoff) &&
        message.at <= cutoff &&
        cutoff <= attempt.startedAt &&
        (message.state !== 'sent' || !claims.has(id)) &&
        (message.from != null || humanMessage(message))
      let state: Reviewed['status'] = known ? status(message) : 'unknown'
      let key: string | undefined
      if (state === 'received' || state === 'acted') {
        if (run && message) key = receiptKey(run.task, attempt, message)
        if (!key) state = 'unknown'
      }
      return [{ id, position: index + 1, state, key }]
    })
  }
}

export function pendingResultFilter(p: Project, task: Task) {
  if (task.resultFilter !== undefined && lookup(p, task.worker)?.pending(task)) return task.resultFilter
}

export function reviewedMessages(p: Project, task: Task): Reviewed[] | undefined {
  if (!task.moveNote?.onlyDeferred && !task.resultFilter?.onlyDeferred) return
  const view = lookup(p, task.worker)
  if (!view) return
  return view.pending(task)?.onlyDeferred?.map((id) => {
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
    const result = task.resultFilter
    if (result === undefined && note?.skipDeferred === undefined && note?.onlyDeferred === undefined) continue
    if (task.worker !== message.to && note?.worker !== message.to && result?.worker !== message.to) continue
    const filter = view.pending(task)
    if (!filter) return
    filters.push({ task, included: filter.onlyDeferred?.includes(message.id) ?? false })
  }
  return filters
}
