import { check } from './validation.mjs'

const validTime = (value) => Number.isSafeInteger(value) && value > 0

// Resume queues a new attempt by returning the scheduler state to
// 'sent'. That cannot undo a previously observed receipt.
export function confirmedStage(m) {
  return m.state === 'sent' && validTime(m.receivedAt) ? 'received' : m.state
}

// A sender can check an exact outbound ID, including after a restart.
// Never bypass normal delivery by exposing the answer to a question,
// a peer's action summary, another worker's message, or a pending issue.
export function messageReceipt(project, sender, args) {
  check(
    args &&
      typeof args === 'object' &&
      !Array.isArray(args) &&
      Object.keys(args).length === 1 &&
      Object.hasOwn(args, 'id') &&
      typeof args.id === 'string' &&
      args.id.trim() &&
      args.id.length <= 256,
    'Use only the exact message ID returned by relay_send.',
  )
  const matches = project.messages.filter((m) => m.id === args.id)
  const [m] = matches
  check(
    matches.length === 1 &&
      sender?.id &&
      m.from === sender.id &&
      !m.createdByUser &&
      m.to &&
      m.to !== m.from &&
      ['message', 'question', 'handoff'].includes(m.kind) &&
      ['sent', 'received', 'acted'].includes(m.state) &&
      validTime(m.at),
    'No receipt available for this thread and message.',
  )
  // Keep the last confirmed stage separate from problems that happened
  // after receipt. A failed turn can still have received the handoff.
  const state = confirmedStage(m)
  const retry = state !== m.state
  const issue =
    (m.dismissed || m.defer) && state === 'sent' && validTime(m.withdrawnAt)
      ? 'withdrawn'
      : m.dismissed
        ? 'dismissed'
        : m.failed
          ? 'failed'
          : undefined
  return {
    id: m.id,
    kind: m.kind,
    state,
    ...(retry && !issue && { retryPending: true }),
    sentAt: m.at,
    ...(state !== 'sent' && validTime(m.receivedAt) && { receivedAt: m.receivedAt }),
    ...(m.state === 'acted' && validTime(m.actedAt) && { actedAt: m.actedAt }),
    ...(m.defer === true && { deferred: true }),
    ...(issue && { issue }),
  }
}
