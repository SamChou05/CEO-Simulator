import { matchesDeferredChoice } from '../server/deferred-messages.mjs'
import { validResultFilter } from '../server/result-filter.mjs'
import { identifier, timestamp } from '../server/attempt-evidence.mjs'
import { uniqueById } from './records'
import type { Attempt, Message, Project, Task } from './types'

type Run = { task: Task; attempt: Attempt; index: number }

// The same deferred ID can be reserved again after a lost turn/start.
// Only the message's current Relay attempt can own its receipt. Native
// turn IDs can repeat across accounts and are never lookup keys.
function indexRuns(p: Project) {
  const tasks = new Set(uniqueById(p.tasks))
  const runs = new Map<string, Run | undefined>()
  for (const task of p.tasks) {
    if (task.attempts != null && !Array.isArray(task.attempts)) return new Map<string, Run>()
    for (const [index, attempt] of (task.attempts ?? []).entries()) {
      if (!attempt) return new Map<string, Run>()
      const eligible = tasks.has(task) && !runs.has(attempt.id)
      runs.set(attempt.id, eligible ? { task, attempt, index } : undefined)
    }
  }
  for (const message of p.messages ?? []) {
    if (message.attempts != null && !Array.isArray(message.attempts)) return new Map<string, Run>()
    for (const attempt of message.attempts ?? []) {
      if (!attempt) return new Map<string, Run>()
      runs.delete(attempt.id)
    }
  }

  return runs
}

export type MoveInfo = { source?: Attempt; queue: boolean; valid: boolean }

export function attemptReceipts(p: Project) {
  const workers = new Map(uniqueById(p.workers).map((w) => [w.id, w]))
  let index: ReturnType<typeof indexRuns> | undefined
  const runs = () => (index ??= indexRuns(p))
  let messages: Map<string, Message> | undefined

  function ownsRun(attempt: Attempt) {
    const worker = workers.get(attempt.worker)
    if (!worker) return false
    const { accountId = 'default' } = worker
    const { accountId: dispatched = 'default' } = attempt
    return [attempt.id, attempt.worker, accountId].every(identifier) && dispatched === accountId
  }

  // Only historical report links need the extra native identity check.
  // Look up attempts by Relay ID, then reject an ambiguous provider receipt.
  const turnKey = (attempt: Attempt) => (attempt.accountId ?? 'default') + '\0' + attempt.turn
  let turns: Map<string, Attempt | undefined> | undefined
  function confirmed(id: string) {
    const run = runs().get(id)
    if (
      !run ||
      p.demo ||
      !identifier(run.task.id) ||
      !ownsRun(run.attempt) ||
      !identifier(run.attempt.turn) ||
      !timestamp(run.attempt.startedAt)
    )
      return
    if (!turns) {
      turns = new Map()
      for (const rows of [p.tasks, p.messages ?? []]) {
        for (const row of rows) {
          for (const attempt of row.attempts ?? []) {
            if (!identifier(attempt?.turn)) continue
            const key = turnKey(attempt)
            turns.set(key, turns.has(key) ? undefined : attempt)
          }
        }
      }
    }
    if (turns.get(turnKey(run.attempt)) === run.attempt) return run
  }

  // A review can show only the receiving attempt. Resolve the recorded source
  // in that same task, never by the current owner or the nearest timestamp.
  function moveSource(attempt: Attempt, commandTask?: string) {
    const note = attempt.moveNote
    if (!attempt.id || !note?.attempt || !note.worker || note.worker !== attempt.worker) return
    const run = runs().get(attempt.id)
    const prior = runs().get(note.attempt)
    if (!run || run.attempt !== attempt || !prior || prior.task !== run.task || prior.index >= run.index)
      return
    const { task } = run
    if (commandTask && task.id !== commandTask) return
    const source = prior.attempt
    if (
      ((note.skipDeferred !== undefined ||
        note.onlyDeferred !== undefined ||
        note.holdForBrief !== undefined) &&
        (p.demo || task.planOnly || !identifier(task.id) || !ownsRun(source) || !ownsRun(attempt))) ||
      !['failed', 'interrupted'].includes(source.status) ||
      !source.worker ||
      source.worker === attempt.worker ||
      !timestamp(attempt.startedAt) ||
      !timestamp(source.startedAt) ||
      source.startedAt > attempt.startedAt ||
      (source.endedAt !== undefined &&
        (!timestamp(source.endedAt) ||
          source.endedAt < source.startedAt ||
          source.endedAt > attempt.startedAt))
    )
      return
    if (note.onlyDeferred !== undefined) {
      // A failed bind can intervene, but the choice cannot span a different
      // recipient or another submission of the moved assignment.
      const between = task.attempts?.slice(prior.index + 1, run.index)
      if (
        ('planning' in source && source.planning) ||
        ('planning' in attempt && attempt.planning) ||
        between?.some((prior) => prior.worker !== attempt.worker || prior.turn || prior.moveNote)
      )
        return
    }
    return source
  }

  // The dispatch and its selected subset are historical. Only the current
  // message receipt can link an attachment to this particular Relay attempt.
  function moveInfo(attempt: Attempt, commandTask?: string): MoveInfo {
    const note = attempt.moveNote
    const filter = attempt.resultFilter
    if (filter !== undefined) {
      // A result handoff has no source attempt in this project. A failed
      // bind can precede its first submission, and ownership can change later.
      const run = runs().get(attempt.id)
      const valid =
        !!run &&
        run.attempt === attempt &&
        (!commandTask || run.task.id === commandTask) &&
        !p.demo &&
        !run.task.planOnly &&
        !('planning' in attempt && attempt.planning) &&
        identifier(run.task.id) &&
        timestamp(attempt.startedAt) &&
        ownsRun(attempt) &&
        note === undefined &&
        validResultFilter(run.task, filter) &&
        filter.worker === attempt.worker &&
        matchesDeferredChoice(filter, attempt.skippedDeferred, attempt.deferred) &&
        !run.task.attempts?.some(
          (other, index) =>
            (other !== attempt && other.resultFilter !== undefined) ||
            (index < run.index &&
              (other.worker !== attempt.worker || other.turn || other.moveNote || other.deferred)),
        )
      return { queue: true, valid }
    }
    const source = note && moveSource(attempt, commandTask)
    const queue = note?.skipDeferred !== undefined || note?.onlyDeferred !== undefined
    const valid = queue
      ? !!source &&
        attempt.skippedDeferred !== undefined &&
        matchesDeferredChoice(note, attempt.skippedDeferred, attempt.deferred)
      : attempt.skippedDeferred === undefined
    return { source, queue, valid }
  }

  function message(id: string) {
    messages ??= new Map(uniqueById(p.messages).map((m) => [m.id, m]))
    return messages.get(id)
  }

  function lookup(id: string) {
    const m = message(id)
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
    const run = runs().get(m.attempt)
    const recipient = workers.get(m.to)
    if (!run || !recipient) return
    const { task, attempt } = run
    if (
      !identifier(task.id) ||
      task.planOnly ||
      ('planning' in attempt && attempt.planning) ||
      attempt.worker !== m.to ||
      !ownsRun(attempt) ||
      !moveInfo(attempt).valid ||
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
  return {
    moveInfo,
    lookup,
    confirmed,
    message,
    worker: (id: string) => workers.get(id),
    run: (id: string) => runs().get(id),
  }
}

export function deferredAttachments(p: Project) {
  return attemptReceipts(p).lookup
}
