// Bound the queue on send. Every eligible finding can then fit in a single
// assignment without truncation or a background turn to drain the backlog.
const maxItems = 8
const maxBytes = 16 * 1024
const pending = (m) => m.defer && m.state === 'sent' && !m.dismissed
const available = (m) => pending(m) && !m.attempt && !m.failed

function bytes(m) {
  let size = 0
  for (const text of [m.text, m.files, m.remaining]) {
    if (text === undefined) continue
    if (typeof text !== 'string') throw new Error('Deferred message fields must be text.')
    size += Buffer.byteLength(text)
  }
  return size
}

export function checkDeferred(project, to, input) {
  if (input.defer === undefined || input.defer === false) return
  if (input.defer !== true) throw new Error('defer must be a boolean.')
  if (input.kind === 'question' || input.replyTo)
    throw new Error('Questions and replies must use immediate delivery.')
  const queued = project.messages.filter((m) => m.to === to && pending(m))
  if (queued.length >= maxItems || queued.reduce((total, m) => total + bytes(m), bytes(input)) > maxBytes)
    throw new Error(
      'The next assignment can receive up to 8 deferred messages totaling 16 KiB. Shorten the message or review the queue.',
    )
}

// These are context for an assignment, never the reason it started. Keep
// them separate from the initiating delivery and its peer turn allowance.
export function deferredFor(project, to) {
  return project.messages.filter((m) => m.to === to && available(m)).reverse()
}

export function reserveDeferred(attempt, messages) {
  if (!messages.length) return
  attempt.deferred = messages.map((m) => m.id)
  for (const m of messages) m.attempt = attempt.id
}

export function dismissDeferred(project, id) {
  const m = project.messages.find((item) => item.id === id)
  if (!m || !available(m)) throw new Error('This message is no longer waiting for a future assignment.')
  m.dismissed = true
  return m
}
