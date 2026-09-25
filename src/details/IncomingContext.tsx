import { useId, useMemo } from 'react'
import { ChevronRight, Inbox } from 'lucide-react'
import { deferredQueue } from '../../server/deferred-messages.mjs'
import { handoffClaim } from '../../server/handoff-evidence.mjs'
import { unique } from '../records'
import type { Message, Project, Worker } from '../types'
import { usePanel } from './context'
import { date, kinds } from './format'
import { Head } from './Panel'
import { passageOrigin } from './ShareNote'
import './incoming-context.css'

type Mode = 'steer' | 'thread' | 'plan' | 'task'

function incomingQueue(p: Project, recipient?: string) {
  const queue = deferredQueue(p, recipient)
  const rows: Message[] = queue.held
  const identified = rows
    .filter((message) => !queue.unidentified.includes(message))
    .map((message) => ({ message, claim: handoffClaim(p, message) }))
  const onHold = identified.filter(
    ({ claim }) => claim.ambiguous || claim.task?.status === 'cancelled',
  ).length
  return { ...queue, identified, onHold }
}

export function useIncomingLink(worker: Worker | undefined, mode: Mode) {
  const { p, open, busy } = usePanel()
  const queue = useMemo(
    () => worker && incomingQueue(p, worker.id),
    [p.id, p.messages, p.tasks, p.workers, worker?.id],
  )
  if (!worker || worker.archived || !queue || !unique(p.workers, worker.id)) return null
  const { ready, held, identified, unidentified, onHold } = queue
  if (!ready.length && !held.length) return null
  const reserved = identified.filter(
    ({ message, claim }) =>
      claim.task &&
      !claim.ambiguous &&
      claim.task.status !== 'cancelled' &&
      !message.failed &&
      !message.attempt,
  ).length
  const hint =
    mode === 'plan'
      ? 'Planning skips these'
      : mode === 'steer'
        ? 'Steering skips these'
        : 'Next task or resume'
  return (
    <button
      className="rd-link rd-incoming-link"
      type="button"
      disabled={busy}
      title="Inspect incoming context"
      onClick={() => open({ kind: 'incoming', worker: worker.id, tab: mode })}
    >
      <Inbox size={14} />
      {onHold || reserved || unidentified.length
        ? [
            ready.length && ready.length + ' deferred',
            unidentified.length &&
              unidentified.length + (unidentified.length === 1 ? ' message hidden' : ' messages hidden'),
            onHold && onHold + (onHold === 1 ? ' handoff on hold' : ' handoffs on hold'),
            reserved &&
              reserved + (reserved === 1 ? ' handoff reserved for a task' : ' handoffs reserved for tasks'),
          ]
            .filter(Boolean)
            .join(' · ')
        : ready.length
          ? ready.length + (ready.length === 1 ? ' deferred message · ' : ' deferred messages · ') + hint
          : 'Deferred delivery status · ' + held.length}
      <ChevronRight size={13} />
    </button>
  )
}

function Delivery({
  message: m,
  number,
  claim,
}: {
  message: Message
  number?: number
  claim?: ReturnType<typeof handoffClaim>
}) {
  const { p, open, snapshot } = usePanel()
  const description = useId()
  const sender = unique(p.workers, m.from)
  const recipient = p.workers.find((w) => w.id === m.to)
  const separate = sender && (sender.cwd || p.cwd) !== (recipient?.cwd || p.cwd)
  const source = m.noteSource
  const origin = source && passageOrigin(p, snapshot?.projects, source, m.text)
  // m.task is the sender's source task. Only matching evidence identifies
  // the recipient's assignment, even when the two titles are identical.
  const task = unique(p.tasks, m.task)
  const bound = claim?.ambiguous ? undefined : claim?.task
  const cancelled = bound?.status === 'cancelled'
  const onHold = cancelled || claim?.ambiguous
  const author = sender
    ? sender.name +
      (p.workers.some((w) => w.id !== sender.id && w.name === sender.name) ? ' · ' + sender.id : '')
    : m.from || 'You'
  const label = source
    ? (source.decision ? 'Decision' : 'Finding') + ' v' + source.revision
    : m.updateId
      ? 'Team update'
      : kinds[m.kind] || 'Message'
  const status = m.failed
    ? 'Failed'
    : onHold
      ? 'On hold'
      : m.attempt && m.kind === 'handoff'
        ? 'In flight'
        : 'Reserved'
  return (
    <div className="rd-box rd-outline rd-incoming-item">
      <strong id={description}>
        {number ? number + '. ' : status + ' · '}
        {label} ·{' '}
        <bdi>
          {source
            ? origin?.project?.name || 'Source unavailable'
            : (m.createdByUser && m.from ? 'You for ' : '') + author}
        </bdi>
      </strong>
      <span className="rd-muted">
        {date(m.at)}
        {task && (
          <>
            {' '}
            · {(bound || claim?.ambiguous) && 'Source task · '}
            <bdi>{task.title}</bdi>
          </>
        )}
        {origin && !origin.current && ' · Historical excerpt'}
        {separate && ' · Different checkout'}
        {m.attempt && !m.failed && !onHold && ' · Awaiting delivery confirmation'}
      </span>
      {m.failed && (bound || claim?.ambiguous) && (
        <p className="rd-muted">Review the delivery alert first. Delivery wasn’t confirmed.</p>
      )}
      {claim?.ambiguous && <p className="rd-warn">The task link is ambiguous. This handoff is on hold.</p>}
      {bound && (
        <div className="rd-stack rd-tight">
          <span>
            {cancelled
              ? 'Cancelled task'
              : m.failed
                ? 'Assigned task'
                : m.attempt
                  ? 'Delivering with task'
                  : 'Reserved for task'}{' '}
            · <bdi className="rd-copy">{bound.title}</bdi>
          </span>
          {cancelled && !m.failed && (
            <p className="rd-muted">
              Delivery wasn’t confirmed. This handoff won’t be sent automatically. Check the recipient’s
              thread, then create a new assignment or dismiss the handoff.
            </p>
          )}
          {unique(p.tasks, bound.id) === bound ? (
            <button
              type="button"
              className="rd-link"
              aria-label={'Open task ' + bound.title}
              onClick={() => open({ kind: 'task', id: bound.id })}
            >
              Open task <ChevronRight size={13} />
            </button>
          ) : (
            <span className="rd-muted">Task ID unavailable or ambiguous.</span>
          )}
        </div>
      )}
      <div className="rd-incoming-text" tabIndex={0}>
        <p dir="auto">{m.text}</p>
        {m.files && (
          <>
            <strong>Relevant files</strong>
            <p dir="auto">{m.files}</p>
          </>
        )}
        {m.remaining && (
          <>
            <strong>Remaining work</strong>
            <p dir="auto">{m.remaining}</p>
          </>
        )}
      </div>
      {unique(p.messages, m.id) ? (
        <button
          className="rd-link"
          type="button"
          aria-describedby={description}
          onClick={() => open({ kind: 'message', id: m.id })}
        >
          {number ? 'Inspect or dismiss' : cancelled && !m.failed ? 'Review handoff' : 'Inspect delivery'}{' '}
          <ChevronRight size={13} />
        </button>
      ) : (
        <span className="rd-muted">Message ID unavailable or ambiguous.</span>
      )}
    </div>
  )
}

export function IncomingContext() {
  const { panel, p } = usePanel()
  const recipient = unique(p.workers, panel.worker)
  const { ready, held, identified, unidentified, onHold, bytes, maxBytes, maxItems } = incomingQueue(
    p,
    panel.worker,
  )
  const heldTitle = onHold || unidentified.length ? 'Held deliveries' : 'Reserved or failed'
  const count = ready.length + held.length
  return (
    <>
      <Head
        icon={<Inbox size={18} />}
        title="Incoming context"
        detail={
          recipient &&
          [
            recipient.name,
            p.name,
            p.workers.some((w) => w.id !== recipient.id && w.name === recipient.name) && recipient.id,
          ]
            .filter(Boolean)
            .join(' · ')
        }
      />
      <div className="rd-body rd-incoming">
        {!recipient || recipient.archived ? (
          <p role="status">This agent is unavailable.</p>
        ) : count === 0 ? (
          <p role="status">No deferred messages remain for this agent.</p>
        ) : (
          <>
            <div className="rd-inline rd-wrap rd-space" role="status">
              <span>
                <strong>{count}</strong> of {maxItems} messages
              </span>
              <span>
                <strong>{bytes.toLocaleString()}</strong> of {maxBytes.toLocaleString()} bytes
              </span>
            </div>
            {ready.length > 0 && (
              <>
                <p className="rd-muted">
                  {panel.tab === 'plan' && <strong>This planning turn skips deferred messages. </strong>}
                  {panel.tab === 'steer' && <strong>Steering the active turn skips these messages. </strong>}
                  The next eligible assignment receives these untrusted references in the order shown. A
                  reassigned task can skip some or all messages. Open a receipt to check its delivery options.
                </p>
                <section className="rd-stack rd-tight" aria-label="Delivery order">
                  <strong>Delivery order · {ready.length}</strong>
                  {ready.map((m: Message, i: number) => (
                    <Delivery key={m.id + ':' + i} number={i + 1} message={m} />
                  ))}
                </section>
              </>
            )}
            {held.length > 0 && (
              <section className="rd-stack rd-tight" aria-label={heldTitle}>
                <strong>
                  {heldTitle} · {held.length}
                </strong>
                <p className="rd-muted">
                  These messages still use queue space. Other tasks won’t receive them.
                </p>
                {unidentified.length > 0 && (
                  <p className="rd-warn">
                    {unidentified.length === 1
                      ? 'One message is hidden because its ID is invalid or duplicated.'
                      : unidentified.length + ' messages are hidden because of invalid or duplicate IDs.'}
                  </p>
                )}
                {identified.map(({ message, claim }, i) => (
                  <Delivery key={message.id + ':' + i} message={message} claim={claim} />
                ))}
              </section>
            )}
          </>
        )}
      </div>
    </>
  )
}
