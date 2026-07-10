import type { Message } from './types'

// A deferred message keeps the original delivery preference after dispatch.
export function pendingAssignment(m: Message) {
  return !!m.defer && m.state === 'sent' && !m.attempt && !m.failed && !m.dismissed
}

const labels = {
  dismissed: 'Dismissed',
  failed: 'Failed',
  deferred: 'Next assignment',
  sent: 'Sent',
  received: 'Received',
  acted: 'Acted on',
}

export function deliveryState(m: Message) {
  if (m.dismissed) return 'dismissed'
  if (m.failed) return 'failed'
  return pendingAssignment(m) ? 'deferred' : m.state
}

export function deliveryLabel(m: Message): string {
  return labels[deliveryState(m)]
}
