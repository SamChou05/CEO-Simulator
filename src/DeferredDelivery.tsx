import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { pendingAssignment } from './messageDelivery'
import { label } from './model'
import type { DetailProps, Message } from './types'

export function DeliveryTiming({ onChange }: { onChange: (defer: boolean) => void }) {
  return (
    <label className="rd-check">
      <input type="checkbox" name="defer" onChange={(e) => onChange(e.target.checked)} />
      <span className="rd-fill rd-stack rd-tight">
        <span>Deliver with next assignment</span>
        <span className="rd-muted">
          Save this for the recipient’s next task or resume. It won’t interrupt work or start a separate turn.
        </span>
      </span>
    </label>
  )
}

type Props = Pick<DetailProps, 'p' | 'open'> & {
  message: Message
  busy: boolean
  dismiss: () => void
}

export function DeferredReceipt({ p, open, message: m, busy, dismiss }: Props) {
  const [confirm, setConfirm] = useState(false)
  if (!m.defer || m.dismissed || m.failed) return null
  if (pendingAssignment(m))
    return (
      <div className="rd-box rd-stack rd-tight">
        <span className="rd-name">Waiting for the next assignment</span>
        <p className="rd-muted">{label(p, m.to)} will get this when an assignment starts or resumes.</p>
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
  const target = p.tasks.find((t) =>
    t.attempts?.some((a) => a.worker === m.to && a.id === m.attempt && a.deferred?.includes(m.id)),
  )
  if (!target) return <span className="rd-muted">Delivered with an assignment.</span>
  return (
    <button className="rd-row" onClick={() => open({ kind: 'task', id: target.id })}>
      <span className="rd-fill">Delivered with {target.title}</span>
      <ChevronRight size={14} />
    </button>
  )
}
