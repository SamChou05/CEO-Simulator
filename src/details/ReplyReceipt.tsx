import { useId, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import {
  deliveryLabel,
  effortHoldsDelivery,
  pendingExchangeMember,
  priorReceipt,
  type DeliveryHold,
} from '../messageDelivery'
import { label } from '../model'
import { workSignals } from '../overview/waits.mjs'
import { unique } from '../records'
import type { Issue, Message, Project, Snapshot, Worker } from '../types'
import { usePanel } from './context'
import { Block } from './Panel'
import { date } from './format'
import { ResumeQueue } from './ResumeQueue'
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

export function RecipientQueue({
  worker,
  draft,
  message,
}: {
  worker: Worker
  draft?: boolean
  message?: Message
}) {
  const { p, open, run, foreground, busy, panel } = usePanel()
  const notice = useId()
  const [saved, setSaved] = useState<string>()
  // messageLinks supplies the unique paused recipient. On an answered question
  // the return delivery owns the version, never the original question.
  const version = message?.resumeVersion
  const scope =
    !draft &&
    message &&
    panel.kind === 'message' &&
    panel.id &&
    (panel.id === message.id || panel.id === message.replyTo) &&
    foreground !== false &&
    !p.demo &&
    !p.activityStale &&
    !p.storageHold &&
    message.to === worker.id &&
    !message.reservedFor &&
    !message.deliveryHold &&
    message.withdrawnAt == null &&
    typeof version === 'string' &&
    /^[a-f0-9]{64}$/i.test(version)
      ? JSON.stringify([p.id, worker.id, message.id, version])
      : undefined
  const acknowledged = scope && saved === scope
  return (
    <div className="rd-box rd-callout rd-tight">
      <span role="status" id={notice}>
        {acknowledged ? (
          'Resume saved. Waiting for an updated receipt.'
        ) : (
          <>
            <strong>{worker.name}’s queue is paused.</strong>{' '}
            {draft ? 'You can send now. Delivery will wait.' : 'Delivery is on hold.'}
            {scope && ' Resuming the entire agent queue may start other tasks or messages first.'}
            {p.paused &&
              (scope ? ' The project queue will stay paused.' : ' The project queue is also paused.')}
          </>
        )}
      </span>
      {scope && message && !acknowledged && <ResumeQueue worker={worker} message={message} />}
      <div className="rd-inline rd-wrap">
        {scope && message && !acknowledged && (
          <button
            key={scope}
            type="button"
            className="rd-btn"
            aria-describedby={notice}
            disabled={busy}
            onClick={() =>
              run('resumeRecipient', { worker: worker.id, id: message.id, expectedVersion: version }, () =>
                setSaved(scope),
              )
            }
          >
            Resume agent queue
          </button>
        )}
        <button type="button" className="rd-link" onClick={() => open({ kind: 'thread', id: worker.id })}>
          Open {worker.name}’s thread <ChevronRight size={13} />
        </button>
      </div>
    </div>
  )
}

// Only the exact queue head can inherit Overview's connection diagnosis.
// A duplicated account can also appear unavailable, so don't link it here.
export function deliveryConnection(p: Project, m: Message, snapshot?: Snapshot) {
  if (
    !snapshot?.projects ||
    p.activityStale ||
    unique(snapshot.projects, p.id) !== p ||
    m.state !== 'sent' ||
    m.failed ||
    m.dismissed ||
    m.defer ||
    m.attempt ||
    m.withdrawnAt != null ||
    m.from === m.to ||
    !unique(p.workers, m.from)
  )
    return
  if (m.kind === 'question') {
    if (
      m.resume ||
      m.replyTo ||
      m.receivedAt != null ||
      (m.task && unique(p.tasks, m.task)?.worker !== m.from)
    )
      return
  } else if (!m.resume || !m.replyTo) return
  const recipient = unique(p.workers, m.to)
  if (!recipient) return
  const account = recipient.accountId ?? 'default'
  if (!account.trim() || (snapshot.accounts ?? []).filter((a) => a.id === account).length > 1) return
  const wait = workSignals([p], Date.now(), snapshot).find((row) => {
    if (row.worker !== m.to) return false
    if (!m.resume) return row.panel.kind === 'message' && row.panel.id === m.id
    // Other answers may resume the same task. Never borrow their wait.
    return (
      row.panel.kind === 'task' &&
      row.panel.id === m.resume &&
      row.reply?.id === m.id &&
      row.reply.question === m.replyTo
    )
  })
  if (!wait?.secondary) return
  const { panel } = wait.secondary
  if (
    recipient.threadAccountMismatch === true
      ? panel.kind !== 'thread' || panel.id !== recipient.id
      : panel.kind !== 'settings' || panel.tab !== 'account'
  )
    return
  return {
    key: JSON.stringify([p.id, m.id, m.from, m.to, m.replyTo, m.resume, account, panel]),
    reply: !!m.resume,
    label: wait.label,
    detail: wait.detail,
    link: wait.secondary,
  }
}

type Connection = ReturnType<typeof deliveryConnection>

export function DeliveryWait({ wait }: { wait: Connection }) {
  const { p, open } = usePanel()
  return (
    <div className="rd-box rd-stack rd-tight" role="status">
      <strong>
        {wait?.label ?? (p.activityStale ? 'Delivery status may be out of date.' : 'Waiting for delivery')}
      </strong>
      {wait && <span>{wait.detail}</span>}
      <span>
        {wait?.reply
          ? 'The answer is already linked. The original task is waiting on its account. No forwarding needed.'
          : 'Once delivery is confirmed, use “Answer question” here to link your answer to this request.'}
      </span>
      {wait && (
        <button type="button" key={wait.key} className="rd-link" onClick={() => open(wait.link.panel)}>
          {wait.link.label} <ChevronRight size={13} />
        </button>
      )}
    </div>
  )
}

export function ReplyReceipt({
  connection,
  reply,
  paused,
  hold,
}: {
  connection?: Connection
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
        <RecipientQueue worker={paused} message={hold ? undefined : reply} />
      ) : connection ? (
        <DeliveryWait wait={connection} />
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
