import { waiting } from './scheduling.mjs'
import { heldByPeerGuard } from './peer-guard.mjs'

export const sent = (p, key) =>
  p.messages.filter((m) => m.to === key && m.state === 'sent' && !m.failed && !m.dismissed)

// The asking assignment still needs its answer. While the exchange is
// parked for review, let the same worker take unrelated work.
export function blockedByQuestion(p, t) {
  return waiting(p, t.worker).some((m) => m.task === t.id || !heldByPeerGuard(p, m))
}

// Only answers that resume the same assignment may share a turn. Preserve
// chronological order even when a later answer represents the peer budget.
export function deliveryBatch(p, first) {
  if (!first) return []
  if (!first.resume || !first.replyTo) return [first]
  return sent(p, first.to)
    .filter((m) => !m.attempt && m.replyTo && m.resume === first.resume && m.usageRoot === first.usageRoot)
    .reverse()
}

// The original single-message fields remain valid for older saved turns.
export function includesDelivery(record, message) {
  return record.delivery === message || record.message === message || record.deliveries?.includes(message)
}

// Replies can arrive before their task has finished, failed, or reached a
// dependency gate. They must never consume a standalone turn in that gap.
export function nextDelivery(p, workerId) {
  const first = sent(p, workerId).findLast((m) => {
    if (m.defer || m.attempt || heldByPeerGuard(p, m)) return false
    if (!m.resume) return true
    const t = p.tasks.find((x) => x.id === m.resume)
    return t?.worker === workerId && t.status === 'queued' && !t.waitReason
  })
  // A manual answer must not bypass the peer cap on automatic replies.
  if (!first?.resume || (first.from && !first.createdByUser)) return first
  return deliveryBatch(p, first).find((m) => m.from && !m.createdByUser) || first
}

// A failed asking turn may not have reached its normal transition to peer
// waiting. Both Resume controls must retain its questions and pending answers.
export function resumeTask(p, t) {
  t.status = 'queued'
  if (waiting(p, t.worker).some((m) => m.task === t.id)) t.peer = true
  for (const m of p.messages) {
    if (m.resume !== t.id || m.to !== t.worker || m.state !== 'sent' || m.dismissed) continue
    t.peer = true
    if (m.failed) {
      m.failed = false
      m.attempt = null
    }
  }
}
