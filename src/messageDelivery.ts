import type { Message } from './types'

// A deferred message keeps the original delivery preference after dispatch.
export function pendingAssignment(m: Message) {
  return !!m.defer && m.state === 'sent' && !m.attempt && !m.failed && !m.dismissed
}

const labels = {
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
  return labels[deliveryState(m)]
}
