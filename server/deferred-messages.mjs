import { handoffClaim } from './handoff-evidence.mjs'

// Bound the queue on send. Every eligible finding can then fit in a single
// assignment without truncation or a background turn to drain the backlog.
const maxItems = 8
const maxBytes = 16 * 1024
const pending = (m) => m.defer && m.state === 'sent' && !m.dismissed
const available = (m) => pending(m) && !m.attempt && !m.failed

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

export function checkDeferred(project, to, input) {
  if (input.defer === undefined || input.defer === false) return
  if (input.defer !== true) throw new Error('defer must be a boolean.')
  if (input.kind === 'question' || input.replyTo)
    throw new Error('Questions and replies must use immediate delivery.')
  const queued = pendingFor(project, to)
  if (queued.length >= maxItems || bytes(input) + totalBytes(queued) > maxBytes)
    throw new Error(
      'The next assignment can receive up to 8 deferred messages totaling 16 KiB. Shorten the message or review the queue.',
    )
}

const pendingFor = (project, to) => project.messages.filter((m) => m.to === to && pending(m))
const totalBytes = (messages) => messages.reduce((total, m) => total + bytes(m), 0)

// A queued task's immutable handoff reference owns the delivery until it
// starts or is cancelled. Queue order alone cannot identify that assignment.
function ordered(project, rows, task) {
  return rows
    .filter((m) => {
      if (!available(m)) return false
      const { task: bound, ambiguous } = handoffClaim(project, m)
      return !ambiguous && (!bound || bound === task)
    })
    .reverse()
}

// Failed and reserved deliveries still use queue capacity, but must never
// appear in the ordered list for another assignment.
export function deferredQueue(project, to) {
  const rows = pendingFor(project, to)
  const ready = ordered(project, rows)
  return {
    ready,
    held: rows.filter((m) => !ready.includes(m)),
    bytes: totalBytes(rows),
    maxBytes,
    maxItems,
  }
}

// These are context for an assignment, never the reason it started. Keep
// them separate from the initiating delivery and its peer turn allowance.
export function deferredFor(project, to, task) {
  return ordered(project, pendingFor(project, to), task)
}

export function reserveDeferred(attempt, messages) {
  if (!messages.length) return
  attempt.deferred = messages.map((m) => m.id)
  for (const m of messages) m.attempt = attempt.id
}

export function dismissDeferred(project, id) {
  const m = project.messages.find((item) => item.id === id)
  if (!m || !available(m)) throw new Error('This message is no longer waiting for a future assignment.')
  const { task, ambiguous } = handoffClaim(project, m)
  if (ambiguous)
    throw new Error('This handoff has ambiguous task links. Check the project before dismissing it.')
  if (task && task.status !== 'cancelled') throw new Error('This handoff is reserved for its assigned task.')
  m.dismissed = true
  return m
}
