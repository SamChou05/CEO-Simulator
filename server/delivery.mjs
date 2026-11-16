import { terminal, waiting } from './scheduling.mjs'
import { heldByStop } from './stop.mjs'
import { heldByPeerGuard } from './peer-guard.mjs'
import { automaticDeliveryCheck, automaticUpdate } from './completion-address.mjs'
import { resumeInstruction, revisionFeedback } from './revision-input.mjs'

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

// Older reviews could strand a reply on an assignment that cannot resume.
// Keep the exchange readable. Dropping the resume link would silently start
// a new turn or steer unrelated work on the previous owner.
export function retireStaleReplies(p, candidates = p.messages) {
  const retired = new Map()
  for (const m of candidates) {
    if (!m.resume || m.state !== 'sent' || m.dismissed) continue
    const t = p.tasks.find((t) => t.id === m.resume)
    if (t && t.worker === m.to && !terminal(t)) continue
    m.dismissed = true
    m.failed = false
    m.dismissReason = !t
      ? 'The original assignment no longer exists.'
      : t.worker !== m.to
        ? 'The original assignment moved to another worker.'
        : 'The original assignment was ' + t.status + '.'
    if (m.attempt) m.dismissReason += ' Delivery was not confirmed.'
    retired.set(m.id, m)
  }
  if (!retired.size) return []
  for (const i of p.issues) {
    if (i.closed || !['delivery', 'failed', 'interrupted'].includes(i.kind)) continue
    const ids = i.deliveries || [i.message]
    if (
      ids.length &&
      ids.every((id) => {
        const m = retired.get(id)
        return m && i.worker === m.to && (!i.task || i.task === m.resume)
      })
    )
      i.closed = 'Reply retired'
  }
  return [...retired.values()]
}

// Replies can arrive before their task has finished, failed, or reached a
// dependency gate. They must never consume a standalone turn in that gap.
export function nextDelivery(
  p,
  workerId,
  { steerOnly = false, mismatch = undefined, holdAutomatic = false, sources = undefined } = {},
) {
  const matches = automaticDeliveryCheck(p, mismatch, sources)
  const first = sent(p, workerId).findLast((m) => {
    if (m.defer || m.attempt || heldByPeerGuard(p, m) || heldByStop(p, m)) return false
    if (holdAutomatic && automaticUpdate(m)) return false
    if (!matches(m)) return false
    // A dedicated update cannot be steered into a task that omitted it.
    if ((m.missionQuestion || m.separateDeliveryAt) && steerOnly) return false
    if (!m.resume) return true
    // Keep assignment-bound replies queued without hiding later messages
    // that can be steered into the current turn.
    if (steerOnly) return false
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
  // Both Task and Inbox resume the same pending revision. Do not rebuild
  // instructions from a closed review that could have since been changed.
  if (!revisionFeedback(t)) t.continuation = resumeInstruction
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
