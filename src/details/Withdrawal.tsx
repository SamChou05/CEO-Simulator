import { useState } from 'react'
import type { Message, Task } from '../types'
import { usePanel } from './context'

export function Withdrawal({ message: m, origin }: { message: Message; origin?: Task }) {
  const { p, foreground } = usePanel()
  const workers = p.workers.filter((w) => w.id === m.to)
  const target = workers[0]
  if (workers.length !== 1 || target.archived || !m.withdrawalVersion || foreground === false) return null
  // A new recipient, renamed assignment or background trip invalidates a
  // review even if a later snapshot restores the original display.
  const key = JSON.stringify([
    p.id,
    m.id,
    m.withdrawalVersion,
    m.to,
    target.name,
    m.task,
    origin?.assignmentVersion,
    origin?.title,
  ])
  return <Controls key={key} message={m} recipient={target.name} task={origin?.title} />
}

function Controls({ message: m, recipient, task }: { message: Message; recipient: string; task?: string }) {
  const { run, busy } = usePanel()
  const [phase, setPhase] = useState<'idle' | 'review' | 'unknown' | 'saved'>('idle')
  async function confirm() {
    if (busy || phase !== 'review') return
    const saved = await run('withdrawMessage', { id: m.id, expectedVersion: m.withdrawalVersion })
    setPhase(saved ? 'saved' : 'unknown')
  }
  if (phase === 'saved') return <span role="status">Withdrawal saved. Waiting for the updated receipt.</span>
  if (phase !== 'review')
    return (
      <div className="rd-stack rd-tight">
        {phase === 'unknown' && (
          <span role="alert">
            Withdrawal was not confirmed. Check the latest receipt before trying again.
          </span>
        )}
        <div>
          <button
            type="button"
            className="rd-link rd-warn"
            disabled={busy}
            onClick={() => setPhase('review')}
          >
            Withdraw {m.kind}
          </button>
        </div>
      </div>
    )
  return (
    <div className="rd-box rd-stack rd-tight" role="group" aria-label="Review withdrawal">
      <strong>
        Withdraw this {m.kind} to {recipient}?
      </strong>
      {m.task && (
        <span className="rd-muted">{task ? 'Linked task · ' + task : 'Linked task unavailable'}</span>
      )}
      <p>
        Only this delivery will be removed from the queue. Its record stays here. Active work continues and
        other queued work may start.
      </p>
      <div className="rd-inline rd-wrap">
        <button autoFocus type="button" disabled={busy} className="rd-btn" onClick={() => setPhase('idle')}>
          Keep queued
        </button>
        <button type="button" disabled={busy} className="rd-danger" onClick={confirm}>
          {busy ? 'Withdrawing…' : 'Confirm withdrawal'}
        </button>
      </div>
    </div>
  )
}
