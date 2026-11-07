import { unsentQuestion } from '../server/message-source.mjs'
import { automaticDeliveryCheck } from '../server/completion-address.mjs'
import { uniqueById } from './records'
import type { Issue, Message, Project } from './types'

export function completionLabel(m: Message) {
  return m.oneTime === true ? 'One-time update' : 'Automatic update'
}

function pendingDelivery(m: Message) {
  return m.state === 'sent' && !m.attempt && !m.defer && !m.failed && !m.dismissed
}

export function effortHoldsDelivery(issue: Issue, m: Message) {
  return (
    issue.kind === 'effort' &&
    !issue.closed &&
    issue.worker === m.to &&
    issue.message === m.id &&
    pendingDelivery(m)
  )
}

// The exchange list can include both directions of a single pair.
export function pendingExchangeMember(issue: Issue, m: Message) {
  return (
    !!m.from &&
    (issue.worker === m.from || issue.worker === m.to) &&
    !m.createdByUser &&
    !m.replyTo &&
    pendingDelivery(m)
  )
}

export type DeliveryHold = 'effort' | 'exchange' | 'stop' | 'accounts'

// Index one project snapshot per list. A hold describes a pending delivery,
// never the recipient's whole queue or the history of a previous attempt.
export function deliveryHolds(p: Project) {
  const matches = automaticDeliveryCheck(p)
  const effort = new Map<string, Issue>()
  const exchanges = new Map<string, Issue>()
  const stopped = new Map<string, Issue>()
  for (const issue of p.issues ?? []) {
    if (issue.closed) continue
    if (issue.kind === 'effort' && issue.message) effort.set(issue.message, issue)
    if (issue.kind === 'exchange') for (const id of issue.deliveries ?? []) exchanges.set(id, issue)
    for (const id of issue.stop?.questions ?? []) stopped.set(id, issue)
  }
  const stopping = new Map<string, string>()
  for (const w of uniqueById(p.workers)) if (w.run?.stop && w.run.task) stopping.set(w.id, w.run.task)
  return (m: Message): DeliveryHold | undefined => {
    if (m.state !== 'sent' || m.dismissed || m.failed) return
    if (!m.attempt && !matches(m)) return 'accounts'
    const alert = effort.get(m.id)
    if (alert && effortHoldsDelivery(alert, m)) return 'effort'
    const exchange = exchanges.get(m.id)
    if (exchange && pendingExchangeMember(exchange, m)) return 'exchange'
    if (!m.from || !m.task || m.kind !== 'question') return
    const review = stopped.get(m.id)
    if (
      (stopping.get(m.from) === m.task || (review?.worker === m.from && review.task === m.task)) &&
      unsentQuestion(p, m)
    )
      return 'stop'
  }
}

// Resume resets the state to sent. A confirmed timestamp still belongs to
// the earlier delivery until the recipient confirms this attempt.
export function priorReceipt(m: Message) {
  const at = m.receivedAt
  if (m.state === 'sent' && at != null && Number.isSafeInteger(at) && at > 0) return at
}

// A deferred message keeps the original delivery preference after dispatch.
export function pendingAssignment(m: Message) {
  return (
    !!m.defer &&
    m.state === 'sent' &&
    !priorReceipt(m) &&
    !m.attempt &&
    !m.failed &&
    !m.dismissed &&
    m.withdrawnAt == null
  )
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
  if ((m.dismissed || m.defer) && m.state === 'sent' && m.withdrawnAt != null && !priorReceipt(m))
    return 'withdrawn'
  if (m.dismissed) return 'dismissed'
  if (m.failed) return 'failed'
  if (priorReceipt(m)) return 'retry'
  if (pendingAssignment(m)) return 'deferred'
  // A retry can look like a fresh send. Only the server can verify the
  // complete delivery history and issue a first-dispatch version.
  if (
    m.state === 'sent' &&
    m.canWithdraw === true &&
    m.withdrawalVersion &&
    (m.kind === 'message' || m.kind === 'handoff' || (m.kind === 'question' && m.missionQuestion)) &&
    !m.defer &&
    !m.attempt &&
    !m.replyTo &&
    !('resume' in m && m.resume)
  )
    return 'queued'
  return m.state
}

// A receipt is still real after the turn ends. Check the exact current
// delivery attempt, never another turn on the same agent or a prior retry.
export function unansweredMissionQuestion(m: Message) {
  if (
    !m.missionQuestion ||
    m.kind !== 'question' ||
    m.state !== 'received' ||
    m.dismissed ||
    m.failed ||
    !m.attempt
  )
    return
  const attempt = m.attempts?.at(-1)
  if (attempt?.id !== m.attempt || attempt.worker !== m.to) return
  if (attempt.status === 'completed') return 'Turn ended · No linked answer'
  if (attempt.status === 'interrupted') return 'Interrupted · No linked answer'
  if (attempt.status === 'failed') return 'Turn failed · No linked answer'
}

export function deliveryLabel(m: Message, hold?: DeliveryHold, inbox = false): string {
  if (hold) return 'On hold'
  const unanswered = unansweredMissionQuestion(m)
  if (unanswered) return unanswered
  if (pendingAssignment(m)) {
    if (m.deliveryHold === 'ambiguous') return 'Check task links'
    if (m.deliveryHold === 'cancelled') return 'Needs assignment'
    if (m.reservedFor) return 'Reserved for task'
  }
  const state = deliveryState(m)
  return inbox && state === 'received' ? 'Received · Answer in Inbox' : labels[state]
}
