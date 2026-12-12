import { ChevronRight } from 'lucide-react'
import {
  deliveryLabel,
  effortHoldsDelivery,
  pendingExchangeMember,
  priorReceipt,
  type DeliveryHold,
} from '../messageDelivery'
import { label } from '../model'
import type { Issue, Message, Project, Worker } from '../types'
import { usePanel } from './context'
import { Block } from './Panel'
import { date } from './format'
import { holdsQuestion } from './StopReview'

function reviews(p: Project, m: Message) {
  const ids = new Set<string>()
  const duplicate = new Set<string>()
  for (const i of p.issues) {
    if (ids.has(i.id)) duplicate.add(i.id)
    ids.add(i.id)
  }
  return p.issues.filter((i) => {
    if (!i.id || duplicate.has(i.id)) return false
    if (holdsQuestion(p, i, m)) return true
    if (i.kind === 'effort') return effortHoldsDelivery(i, m)
    if (i.kind === 'exchange' && !i.closed) return i.deliveries?.includes(m.id) && pendingExchangeMember(i, m)
    // A failed group has a representative message plus a full delivery list.
    if (i.message !== m.id && !i.deliveries?.includes(m.id)) return false
    if (i.task && 'resume' in m && m.resume && i.task !== m.resume) return false
    if (i.kind === 'question')
      return !i.closed && m.kind === 'question' && i.worker === m.from && i.task === m.task
    return i.worker === m.to && ['delivery', 'failed', 'interrupted', 'exchange', 'stop'].includes(i.kind)
  })
}

const reviewTitle = (i: Issue, message: Message) =>
  i.kind === 'stop' || i.stop?.questions.includes(message.id)
    ? 'Review stop'
    : i.kind === 'question'
      ? 'Review question'
      : i.kind === 'exchange'
        ? 'Review exchange'
        : i.kind === 'effort'
          ? 'View reasoning hold'
          : 'Review delivery'

// Keep the review scoped to this exact delivery, not the latest failure of
// either worker. A resolved review records a choice, not a delivery receipt.
export function DeliveryReviews({ message }: { message: Message }) {
  const { p, open } = usePanel()
  const issues = reviews(p, message)
  const closed = issues.filter((i) => i.closed)
  const active = issues.filter((i) => !i.closed)
  return (
    <>
      {message.failed && !message.dismissed && (
        <p className="rd-muted">
          {priorReceipt(message)
            ? 'The retry was not confirmed.'
            : message.state === 'sent'
              ? 'Delivery was not confirmed.'
              : 'The turn failed after receipt.'}{' '}
          Check the conversation before resending.
        </p>
      )}
      {active.map((i) => (
        <button
          type="button"
          key={i.id}
          className="rd-row rd-callout"
          onClick={() => open({ kind: 'issue', id: i.id })}
        >
          <span className="rd-stack rd-fill rd-tight">
            <strong>{reviewTitle(i, message)}</strong>
            <span>{i.title}</span>
          </span>
          <ChevronRight size={14} />
        </button>
      ))}
      {closed.length > 0 && (
        <details className="rd-output">
          <summary>Delivery history ({closed.length})</summary>
          {closed.map((i) => (
            <button
              type="button"
              key={i.id}
              className="rd-row"
              onClick={() => open({ kind: 'issue', id: i.id })}
            >
              <span className="rd-stack rd-fill rd-tight">
                <span>
                  {i.title} · {i.closed}
                </span>
                <span className="rd-muted">{date(i.at)}</span>
              </span>
              <ChevronRight size={14} />
            </button>
          ))}
        </details>
      )}
    </>
  )
}

export function RecipientQueue({ worker, draft }: { worker: Worker; draft?: boolean }) {
  const { p, open } = usePanel()
  return (
    <div className="rd-box rd-callout rd-tight" role="status">
      <span>
        <strong>{worker.name}’s queue is paused.</strong>{' '}
        {draft ? 'You can send now. Delivery will wait.' : 'Delivery is on hold.'}
        {p.paused && ' The project queue is also paused.'}
      </span>
      <div>
        <button type="button" className="rd-link" onClick={() => open({ kind: 'thread', id: worker.id })}>
          Open {worker.name}’s thread <ChevronRight size={13} />
        </button>
      </div>
    </div>
  )
}

export function ReplyReceipt({
  reply,
  paused,
  hold,
}: {
  reply: Message
  paused?: Worker
  hold?: DeliveryHold
}) {
  const { p, open } = usePanel()
  const recipient = label(p, reply.to)
  const prior = priorReceipt(reply)
  const at =
    reply.state === 'acted' ? reply.actedAt : reply.state === 'received' ? reply.receivedAt : undefined
  return (
    <div className="rd-box rd-stack rd-tight">
      <div className="rd-inline rd-space rd-wrap">
        <strong>
          Reply to {recipient} · {deliveryLabel(reply, hold)}
        </strong>
        <button className="rd-link" type="button" onClick={() => open({ kind: 'message', id: reply.id })}>
          View reply <ChevronRight size={13} />
        </button>
      </div>
      {prior && <span className="rd-muted">Previously received · {date(prior)}</span>}
      {reply.dismissed ? (
        <p className="rd-muted">{reply.dismissReason || 'Delivery was dismissed.'}</p>
      ) : paused ? (
        <RecipientQueue worker={paused} />
      ) : !hold && reply.state === 'sent' && !reply.failed ? (
        <p className="rd-muted">Waiting for delivery confirmation.</p>
      ) : (
        at != null && <span className="rd-muted">{date(at)}</span>
      )}
      {reply.state === 'acted' && reply.result && (
        <Block
          label={reply.actedByUser ? 'Action recorded by you' : 'Action reported by ' + recipient}
          text={reply.result}
        />
      )}
      <DeliveryReviews message={reply} />
    </div>
  )
}
