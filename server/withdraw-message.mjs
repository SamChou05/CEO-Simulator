import { saveDraft } from './runtime-writes.mjs'
import { createHash } from 'node:crypto'
import { handoffClaim } from './handoff-evidence.mjs'
import { heldByPeerGuard } from './peer-guard.mjs'
import { id } from './store.mjs'
import { check } from './validation.mjs'

// A steer has no message attempt history. Resume clears its reservation,
// and another bind can remove it entirely. Keep even closed reviews as
// contrary evidence. Derived budget alerts are not delivery attempts.
export function firstDispatch(p, deferredUpdates = false) {
  const reserved = new Set()
  const recipients = new Set()
  for (const { id, archived, run } of p.workers) {
    if (!archived) recipients.add(id)
    if (run?.delivery) reserved.add(run.delivery)
    for (const key of run?.deliveries || []) reserved.add(key)
  }
  for (const issue of p.issues) {
    if (issue.message) reserved.add(issue.message)
    for (const key of issue.deliveries || []) reserved.add(key)
  }
  // A resumed assignment may have cleared the message's own reservation.
  // Its attempt still records the deferred IDs sent with the original turn.
  if (deferredUpdates)
    for (const task of p.tasks)
      for (const attempt of task.attempts ?? []) for (const key of attempt.deferred ?? []) reserved.add(key)
  const available = new Map()
  for (const m of p.messages) {
    const automatic = m.completionRule && m.kind === 'message' && !m.createdByUser && !m.peerSent
    // An explicitly requested separate delivery can be withdrawn. Ordinary
    // automatic notices and legacy file warnings cannot be recalled.
    if (deferredUpdates) {
      if (!automatic || m.defer !== true || m.separateDeliveryAt !== undefined) continue
    } else if (
      m.defer ||
      !(m.createdByUser === true || m.peerSent === true || (automatic && m.separateDeliveryAt))
    )
      continue
    if (
      typeof m.id === 'string' &&
      m.id &&
      recipients.has(m.to) &&
      (m.kind === 'message' ||
        m.kind === 'handoff' ||
        // A direct mission question has no asking thread or blocked assignment.
        (m.kind === 'question' && m.missionQuestion && m.createdByUser === true && !m.from && !m.task)) &&
      m.state === 'sent' &&
      !m.resume &&
      !m.replyTo &&
      !m.dismissed &&
      m.withdrawnAt == null &&
      m.failed === undefined &&
      m.attempt === undefined &&
      !m.attempts?.length &&
      m.receivedAt == null &&
      m.actedAt == null &&
      !reserved.has(m.id) &&
      !heldByPeerGuard(p, deferredUpdates ? { ...m, defer: false } : m)
    )
      available.set(m.id, m)
  }
  // Do not index the entire message history. A pending record sharing
  // an ID with any other record, even a historic receipt, is ambiguous.
  if (available.size) {
    const seen = new Set()
    for (const { id } of p.messages) {
      if (!available.has(id)) continue
      if (seen.has(id)) available.delete(id)
      seen.add(id)
    }
  }
  return available
}

function version(p, m) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        p.id,
        m.id,
        m.at,
        m.from,
        m.to,
        m.task,
        m.kind,
        m.text,
        m.files,
        m.remaining,
        m.createdByUser,
        m.peerSent,
        ...(m.separateDeliveryAt
          ? [m.separateDeliveryAt, m.completionRule, m.fromAccount, m.toAccount, m.usageRoot]
          : []),
        ...(m.missionQuestion ? [m.missionQuestion, m.usageRoot] : []),
      ]),
    )
    .digest('hex')
}

export function presentMessages(p) {
  const available = firstDispatch(p)
  // Assignment evidence owns the reservation. Project it onto receipts only
  // for display so a cancellation or delivery cannot leave a stored flag.
  const candidates = new Set()
  for (const { evidence } of p.tasks)
    if (evidence?.kind === 'handoff' && evidence.source?.message) candidates.add(evidence.source.message)
  if (!available.size && !candidates.size) return p.messages
  return p.messages.map((m) => {
    if (available.has(m.id)) return { ...m, canWithdraw: true, withdrawalVersion: version(p, m) }
    if (candidates.has(m.id)) {
      const { task, ambiguous } = handoffClaim(p, m)
      if (ambiguous) return { ...m, deliveryHold: 'ambiguous' }
      if (task?.status === 'cancelled') return { ...m, deliveryHold: 'cancelled' }
      if (task) return { ...m, reservedFor: task.id }
    }
    return m
  })
}

// Commit the dismissal, history event and idempotency receipt together.
// Never wake the queue or change the live message on a failed write.
export function withdrawMessage(coordinator, p, a, op) {
  const previous = p.calls[op]
  if (previous) {
    check(
      previous.result === a.id && previous.withdrawal && previous.withdrawal === a.expectedVersion,
      'This request key already belongs to a different action.',
    )
    return previous.result
  }
  const m = firstDispatch(p).get(a.id)
  check(
    m && a.expectedVersion === version(p, m),
    'This message changed or is no longer waiting for its first dispatch. Review the latest receipt.',
  )
  const at = Date.now()
  const fields = { dismissed: true, withdrawnAt: at, dismissReason: 'Withdrawn before dispatch.' }
  const event = {
    id: id(),
    at,
    worker: m.to,
    kind: 'message',
    ref: m.id,
    text: 'Withdrew a queued ' + m.kind + ' before dispatch',
  }
  const messages = p.messages.map((item) => (item === m ? { ...m, ...fields } : item))
  const receipt = { result: m.id, withdrawal: a.expectedVersion }
  const events = [event, ...p.events].slice(0, 200)
  saveDraft(coordinator, p, { ...p, messages, events, calls: { ...p.calls, [op]: receipt } }, [event])
  Object.assign(m, fields)
  p.calls[op] = receipt
  p.events = events
  coordinator.changed()
  coordinator.pump(p)
  return m.id
}
