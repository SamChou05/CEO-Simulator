import { identifier } from './attempt-evidence.mjs'
import { automaticDeliveryCheck } from './completion-address.mjs'
import { handoffClaim } from './handoff-evidence.mjs'

// Bound the queue on send. Every eligible finding can then fit in a single
// assignment without truncation or a background turn to drain the backlog.
const maxItems = 8
const maxBytes = 16 * 1024

export function validDeferredSelection(ids) {
  return (
    Array.isArray(ids) &&
    ids.length > 0 &&
    ids.length <= maxItems &&
    new Set(ids).size === ids.length &&
    ids.every(validDeferredId)
  )
}

// Absence means normal delivery. Zero records an explicit one-turn
// choice even if another assignment already received the messages.
export function matchesDeferredChoice(note, count, attached = []) {
  const selected = note?.onlyDeferred
  if (note?.skipDeferred === undefined && selected === undefined) return count === undefined
  if (!Array.isArray(attached) || !Number.isInteger(count) || count < 0 || count + attached.length > maxItems)
    return false
  if (selected === undefined) return note.skipDeferred === true && !attached.length
  if (note.skipDeferred !== undefined || !validDeferredSelection(selected)) return false
  // Withdrawals and other assignments can remove reviewed IDs. The rest
  // must still be an ordered subset, with no duplicates or new arrivals.
  let next = 0
  for (const id of attached) {
    next = selected.indexOf(id, next) + 1
    if (!next) return false
  }
  return true
}

// Apply only after computing the current eligible queue. Never reserve a
// message on move or bring back an item that left the queue in the meantime.
export function selectDeferred(queued, note) {
  if (note?.skipDeferred === true) return { deferred: [], skippedDeferred: queued.length }
  if (note?.onlyDeferred === undefined) return { deferred: queued }
  if (!validDeferredSelection(note.onlyDeferred)) throw new Error('Review the queued message selection.')
  const deferred = queued.filter((m) => note.onlyDeferred.includes(m.id))
  return { deferred, skippedDeferred: queued.length - deferred.length }
}

const pending = (m) => m.defer && m.state === 'sent' && !m.dismissed && m.withdrawnAt == null
const available = (m) => pending(m) && !m.attempt && !m.failed
export const validDeferredId = (id) => identifier(id) && id.length <= 256

// An attempt stores only message IDs. Even a historical receipt for another
// recipient makes an ID ambiguous. Index only requested IDs, once per queue.
function messageIndex(project, rows) {
  const matches = new Map()
  for (const { id } of rows) if (validDeferredId(id)) matches.set(id, undefined)
  if (!matches.size) return matches
  for (const m of project.messages) {
    if (matches.has(m.id)) matches.set(m.id, matches.get(m.id) === undefined ? m : null)
  }
  return matches
}

const utf8 = new TextEncoder()

function bytes(m) {
  let size = 0
  for (const text of [m.text, m.files, m.remaining]) {
    if (text === undefined) continue
    if (typeof text !== 'string') throw new Error('Deferred message fields must be text.')
    size += utf8.encode(text).byteLength
  }
  return size
}

export class DeferredQueueLimit extends Error {}

export function checkDeferred(project, to, input) {
  if (input.defer === undefined || input.defer === false) return
  if (input.defer !== true) throw new Error('defer must be a boolean.')
  if (input.kind === 'question' || input.replyTo)
    throw new Error('Questions and replies must use immediate delivery.')
  // Manual sends use the request key as the message ID.
  if (input.key !== undefined && !validDeferredId(input.key))
    throw new Error('Invalid deferred message ID. Use a new request key.')
  const queued = pendingFor(project, to)
  if (queued.length >= maxItems || bytes(input) + totalBytes(queued) > maxBytes) {
    const limit = 'The next assignment can receive up to 8 deferred messages totaling 16 KiB.'
    const matches = messageIndex(project, queued)
    if (queued.some((m) => matches.get(m.id) !== m))
      throw new DeferredQueueLimit(
        limit + ' Messages with invalid or duplicate IDs are on hold and count toward this limit.',
      )
    throw new DeferredQueueLimit(limit + ' Shorten the message or review the queue.')
  }
}

const pendingFor = (project, to) => project.messages.filter((m) => m.to === to && pending(m))
const totalBytes = (messages) => messages.reduce((total, m) => total + bytes(m), 0)

// A queued task's immutable handoff reference owns the delivery until it
// starts or is cancelled. Queue order alone cannot identify that assignment.
function ordered(project, rows, task, matches = messageIndex(project, rows), mismatch = undefined) {
  if (!rows.length) return []
  const deliveryMatches = automaticDeliveryCheck(project, mismatch)
  return rows
    .filter((m) => {
      if (!available(m) || matches.get(m.id) !== m) return false
      if (!deliveryMatches(m)) return false
      const { task: bound, ambiguous } = handoffClaim(project, m)
      return !ambiguous && (!bound || bound === task)
    })
    .reverse()
}

// Failed, reserved and unidentifiable deliveries still occupy queue capacity.
// Withdrawn messages, like dismissed ones, have left the queue.
export function deferredQueue(project, to, task = undefined) {
  const rows = pendingFor(project, to)
  const matches = messageIndex(project, rows)
  const ready = ordered(project, rows, task, matches)
  return {
    ready,
    unidentified: rows.filter((m) => matches.get(m.id) !== m),
    held: rows.filter((m) => !ready.includes(m)),
    bytes: totalBytes(rows),
    maxBytes,
    maxItems,
  }
}

// These are context for an assignment, never the reason it started. Keep
// them separate from the initiating delivery and its peer turn allowance.
export function deferredFor(project, to, task, mismatch) {
  return ordered(project, pendingFor(project, to), task, undefined, mismatch)
}

export function reserveDeferred(attempt, messages) {
  if (!messages.length) return
  attempt.deferred = messages.map((m) => m.id)
  for (const m of messages) m.attempt = attempt.id
}

export function dismissDeferred(project, id) {
  if (!validDeferredId(id))
    throw new Error('Missing or invalid deferred message ID. Check the project before dismissing it.')
  const m = messageIndex(project, [{ id }]).get(id)
  if (m === null) throw new Error('Duplicate message ID. Check the project before dismissing this message.')
  if (!m || !available(m)) throw new Error('This message is no longer waiting for a future assignment.')
  const { task, ambiguous } = handoffClaim(project, m)
  if (ambiguous)
    throw new Error('This handoff has ambiguous task links. Check the project before dismissing it.')
  if (task && task.status !== 'cancelled') throw new Error('This handoff is reserved for its assigned task.')
  m.dismissed = true
  return m
}
