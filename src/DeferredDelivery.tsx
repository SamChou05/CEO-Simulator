import { ChevronRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { handoffClaim } from '../server/handoff-evidence.mjs'
import { deferredAttachments } from './deferredAttachments'
import { pendingAssignment } from './messageDelivery'
import { pendingFilters } from './pendingMessages'
import { label } from './model'
import type { DetailProps, Message } from './types'

export function DeliveryTiming({ onChange }: { onChange: (defer: boolean) => void }) {
  return (
    <label className="rd-check">
      <input type="checkbox" name="defer" onChange={(e) => onChange(e.target.checked)} />
      <span className="rd-fill rd-stack rd-tight">
        <span>Deliver with next assignment</span>
        <span className="rd-muted">
          Save this for the recipient’s next eligible task or resume. It won’t interrupt work or start a
          separate turn.
        </span>
      </span>
    </label>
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

export function DeferredReceipt({ p, open, message: m, busy, dismiss, preparing }: Props) {
  const [confirm, setConfirm] = useState(false)
  const { task: assignment, ambiguous } = handoffClaim(p, m)
  const cancelled = assignment?.status === 'cancelled'
  useEffect(() => {
    setConfirm(false)
  }, [m.id, assignment?.id, cancelled, ambiguous])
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
        {confirm ? (
          <div className="rd-stack rd-tight">
            <p>This keeps the record here and removes it from the delivery queue.</p>
            <div className="rd-inline rd-wrap">
              <button className="rd-btn rd-mini" onClick={() => setConfirm(false)}>
                Keep queued
              </button>
              <button className="rd-danger rd-mini" disabled={busy} onClick={dismiss}>
                Confirm dismissal
              </button>
            </div>
          </div>
        ) : (
          <div>
            <button className="rd-link rd-warn" disabled={busy} onClick={() => setConfirm(true)}>
              Dismiss delivery
            </button>
          </div>
        )}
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
