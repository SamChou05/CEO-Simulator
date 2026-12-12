import type { Issue, Message } from './types'

export function effortHoldsDelivery(issue: Issue, m: Message) {
  return (
    issue.kind === 'effort' &&
    !issue.closed &&
    issue.worker === m.to &&
    issue.message === m.id &&
    m.state === 'sent' &&
    !m.failed &&
    !m.dismissed
  )
}

// Resume resets the state to sent. A confirmed timestamp still belongs to
// the earlier delivery until the recipient confirms this attempt.
export function priorReceipt(m: Message) {
  const at = m.receivedAt
  if (m.state === 'sent' && at != null && Number.isSafeInteger(at) && at > 0) return at
}

// A deferred message keeps the original delivery preference after dispatch.
export function pendingAssignment(m: Message) {
  return !!m.defer && m.state === 'sent' && !priorReceipt(m) && !m.attempt && !m.failed && !m.dismissed
}

const labels = {
  retry: 'Retry pending',
  queued: 'Queued',
  withdrawn: 'Withdrawn',
  dismissed: 'Dismissed',
  failed: 'Failed',
  deferred: 'Next assignment',
  sent: 'Sent',
  received: 'Received',
  acted: 'Acted on',
}

export function deliveryState(m: Message) {
  if (m.dismissed) return m.state === 'sent' && m.withdrawnAt != null ? 'withdrawn' : 'dismissed'
  if (m.failed) return 'failed'
  if (priorReceipt(m)) return 'retry'
  if (pendingAssignment(m)) return 'deferred'
  // A retry can look like a fresh send. Only the server can verify the
  // complete delivery history and issue a first-dispatch version.
  if (
    m.state === 'sent' &&
    m.canWithdraw === true &&
    m.withdrawalVersion &&
    (m.kind === 'message' || m.kind === 'handoff') &&
    !m.defer &&
    !m.attempt &&
    !m.replyTo &&
    !('resume' in m && m.resume)
  )
    return 'queued'
  return m.state
}

export function deliveryLabel(m: Message): string {
  if (pendingAssignment(m)) {
    if (m.deliveryHold === 'ambiguous') return 'Check task links'
    if (m.deliveryHold === 'cancelled') return 'Needs assignment'
    if (m.reservedFor) return 'Reserved for task'
  }
  return labels[deliveryState(m)]
}
