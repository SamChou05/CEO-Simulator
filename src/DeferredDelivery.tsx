import { ChevronRight } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { usePanel } from './details/context'
import { unique } from './records'
import { handoffClaim } from '../server/handoff-evidence.mjs'
import { deferredAttachments } from './deferredAttachments'
import { pendingAssignment } from './messageDelivery'
import { pendingFilters } from './pendingMessages'
import { label } from './model'
import type { DetailProps, Message } from './types'
import './delivery-timing.css'

export function DeliveryTiming({
  deferred,
  onChange,
}: {
  deferred: boolean
  onChange: (defer: boolean) => void
}) {
  return (
    <label className="rd-check">
      <input type="checkbox" name="defer" checked={deferred} onChange={(e) => onChange(e.target.checked)} />
      <span className="rd-fill rd-stack rd-tight">
        <span>Deliver with next assignment</span>
        <span className="rd-muted">
          {deferred
            ? 'Wait for the recipient’s next eligible task or resume.'
            : 'Currently set to deliver as soon as possible.'}
        </span>
      </span>
    </label>
  )
}

// Keep the selected timing beside Send, including when a long handoff or
// an account warning has scrolled the delivery controls out of sight.
export function DeliveryCost({
  deferred,
  queuePaused,
  peerQuestion,
}: {
  deferred: boolean
  queuePaused?: boolean
  peerQuestion?: boolean
}) {
  const { p } = usePanel()
  return (
    <span className="rd-muted delivery-cost" aria-live="polite" aria-atomic="true">
      {p.paused ? 'Project paused. ' : queuePaused ? 'Recipient queue paused. ' : ''}
      {p.demo
        ? 'Simulation only. No live turn.'
        : deferred
          ? 'Next assignment. No extra turn.'
          : peerQuestion
            ? 'The question and reply may each start a turn.'
            : 'Delivery may start a turn or interrupt work.'}
    </span>
  )
}

type Props = Pick<DetailProps, 'p' | 'open'> & {
  message: Message
  preparing?: boolean
  busy: boolean
  dismiss: () => void
}

function PendingDelivery({ p, message, open }: Pick<Props, 'p' | 'message' | 'open'>) {
  const filters = p.demo ? [] : pendingFilters(p, message)
  if (!filters)
    return (
      <p className="rd-muted" role="status">
        Assignment filters unavailable. Refresh to check the current queue.
      </p>
    )
  const timing = (
    <p className="rd-muted">{label(p, message.to)} will get this with the next eligible assignment.</p>
  )
  if (!filters.length) return timing

  const titles = new Map<string, number>()
  const titleKey = (title: string) => title.trim().toLowerCase()
  for (const { task } of filters) {
    const key = titleKey(task.title)
    titles.set(key, (titles.get(key) ?? 0) + 1)
  }
  return (
    <>
      {timing}
      <details>
        <summary>Assignment filters ({filters.length})</summary>
        <div className="rd-stack rd-tight">
          <p className="rd-muted">
            Each choice applies to one attempt. Selection doesn’t reserve this message. Another eligible task
            can receive it first.
          </p>
          {filters.map(({ task, included }) => (
            <button
              type="button"
              className="rd-row"
              key={task.id}
              onClick={() => open({ kind: 'task', id: task.id })}
            >
              <span className="rd-fill">
                <bdi className="rd-ellipsis" title={task.title}>
                  {task.title}
                </bdi>
                <span className="rd-muted">
                  {included ? 'Selected' : 'Left for later'}
                  {(titles.get(titleKey(task.title)) ?? 0) > 1 && (
                    <>
                      {' '}
                      · <bdi>#{task.id}</bdi>
                    </>
                  )}
                </span>
              </span>
              <ChevronRight size={14} aria-hidden />
            </button>
          ))}
        </div>
      </details>
    </>
  )
}

function DeliveryActions({
  p,
  message: m,
  busy,
  dismiss,
  version,
  children,
}: Omit<Props, 'open'> & { version?: string; children: ReactNode }) {
  const { run, foreground } = usePanel()
  const [review, setReview] = useState<'idle' | 'dismiss' | 'separate' | 'saved' | 'unknown'>('idle')
  async function confirm() {
    if (!version || busy || review !== 'separate') return
    const saved = await run('deliverSeparately', { id: m.id, expectedVersion: version })
    setReview(saved ? 'saved' : 'unknown')
  }
  if (foreground === false) return children
  if (review === 'saved')
    return <span role="status">Separate delivery saved. Waiting for the updated receipt.</span>
  if (review === 'separate' || review === 'dismiss') {
    const separate = review === 'separate'
    const target = unique(p.workers, m.to)
    return (
      <div
        className="rd-stack rd-tight"
        role="group"
        aria-label={separate ? 'Review separate delivery' : 'Review dismissal'}
      >
        {separate ? (
          <>
            <strong>
              Queue a separate turn for <bdi>{target?.name}</bdi>?
            </strong>
            <span className="rd-muted">
              <bdi>{label(p, m.from)}</bdi> ({m.fromAccount}) → <bdi>{target?.name}</bdi> ({m.toAccount})
            </span>
            <p>
              This update leaves the next assignment. A separate turn uses tokens and counts toward the
              original task’s turn and peer limits. Other work may wait.
            </p>
            <p className="rd-muted">
              {p.paused || target?.queuePaused
                ? 'The queue stays paused. Delivery waits for resume and any other holds to clear.'
                : 'Delivery may start immediately. Pauses, account holds and budget limits still apply.'}
            </p>
          </>
        ) : (
          <p>This keeps the record here and removes it from the delivery queue.</p>
        )}
        <div className="rd-inline rd-wrap">
          <button
            type="button"
            autoFocus
            className="rd-btn rd-mini"
            disabled={busy}
            onClick={() => setReview('idle')}
          >
            Keep queued
          </button>
          <button
            type="button"
            className={separate ? 'rd-primary rd-mini' : 'rd-danger rd-mini'}
            disabled={busy}
            onClick={separate ? confirm : dismiss}
          >
            {separate ? 'Confirm separate turn' : 'Confirm dismissal'}
          </button>
        </div>
      </div>
    )
  }
  return (
    <>
      {children}
      {review === 'unknown' && (
        <span role="alert">Delivery change unconfirmed. Check the latest receipt before retrying.</span>
      )}
      <div className="rd-inline rd-wrap">
        {version && (
          <button
            type="button"
            className="rd-btn rd-mini"
            disabled={busy}
            onClick={() => setReview('separate')}
          >
            Deliver separately
          </button>
        )}
        <button
          type="button"
          className="rd-link rd-warn"
          disabled={busy}
          onClick={() => setReview('dismiss')}
        >
          Dismiss delivery
        </button>
      </div>
    </>
  )
}

export function DeferredReceipt({ p, open, message: m, busy, dismiss, preparing }: Props) {
  const { foreground, panel, snapshot, p: project } = usePanel()
  const version =
    !p.demo &&
    !p.storageHold &&
    !p.activityStale &&
    foreground !== false &&
    panel.id === m.id &&
    !preparing &&
    (!snapshot || unique(snapshot.projects, p.id) === project) &&
    m.kind === 'message' &&
    m.completionRule &&
    m.separateDeliveryVersion &&
    /^[a-f0-9]{64}$/.test(m.separateDeliveryVersion)
      ? m.separateDeliveryVersion
      : undefined
  const { task: assignment, ambiguous } = handoffClaim(p, m)
  const cancelled = assignment?.status === 'cancelled'
  if (!m.defer || m.dismissed || m.failed) return null
  if (ambiguous)
    return <span className="rd-warn">Delivery on hold. The handoff has conflicting task links.</span>
  if (assignment && !cancelled) {
    return (
      <div className="rd-box rd-stack rd-tight">
        <span className="rd-name">Reserved for assignment</span>
        <p className="rd-muted">
          {m.attempt
            ? 'Waiting for delivery confirmation.'
            : 'Only this task will receive the handoff. Cancelling before dispatch returns it to the delivery queue.'}
        </p>
        <button className="rd-row" onClick={() => open({ kind: 'task', id: assignment.id })}>
          <span className="rd-fill">{assignment.title}</span>
          <ChevronRight size={14} />
        </button>
      </div>
    )
  }
  if (pendingAssignment(m))
    return (
      <div className="rd-box rd-stack rd-tight">
        <DeliveryActions
          key={JSON.stringify([p.id, m.id, version, assignment?.id, cancelled, foreground])}
          p={p}
          message={m}
          busy={busy}
          dismiss={dismiss}
          version={version}
        >
          {cancelled ? (
            <>
              <span className="rd-name">Needs a new assignment</span>
              <p className="rd-muted">
                Delivery to the cancelled task was never confirmed. Check {label(p, m.to)}’s thread, then
                prepare a new assignment or dismiss delivery. Other tasks won’t receive this handoff.
              </p>
            </>
          ) : (
            <>
              <span className="rd-name">Waiting for the next assignment</span>
              {!preparing && <PendingDelivery p={p} message={m} open={open} />}
            </>
          )}
        </DeliveryActions>
      </div>
    )
  if (m.state === 'sent')
    return (
      <span role="status" className="rd-muted">
        Waiting for delivery confirmation.
      </span>
    )
  // A delivery retry can leave this ID on more than one attempt. Use the
  // same proof as Run history, even when the task has since changed owners.
  if (p.demo) return <span className="rd-muted">Delivered with a simulated assignment.</span>
  const receipt = deferredAttachments(p)(m.id)
  if (!receipt?.confirmed || receipt.message !== m)
    return <span className="rd-muted">Delivery recorded. Assignment link unavailable.</span>
  const target = receipt.task
  return (
    <button className="rd-row" onClick={() => open({ kind: 'task', id: target.id })}>
      <span className="rd-fill">Delivered with {target.title}</span>
      <ChevronRight size={14} />
    </button>
  )
}
