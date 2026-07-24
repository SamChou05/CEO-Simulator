import { useState } from 'react'
import { ChevronRight, RotateCcw } from 'lucide-react'
import type { Issue } from '../types'
import { by, label } from '../model'
import { usePanel } from './context'

export function HeldQuestions({ issue }: { issue: Issue }) {
  const { p, open } = usePanel()
  const held = issue.stop?.questions
  if (!held?.length || issue.closed) return null
  const questions = p.messages.filter(
    (m) =>
      held.includes(m.id) &&
      m.from === issue.worker &&
      m.task === issue.task &&
      m.kind === 'question' &&
      m.state === 'sent' &&
      !m.dismissed &&
      !m.failed &&
      !m.attempt,
  )
  if (!questions.length) return null
  return (
    <div className="rd-stack rd-tight">
      <strong>Questions on hold ({questions.length})</strong>
      {questions.map((m) => (
        <button key={m.id} className="rd-row" onClick={() => open({ kind: 'message', id: m.id })}>
          <span className="rd-fill">
            <span className="rd-name">To {label(p, m.to)}</span>
            <span className="rd-ellipsis">{m.text}</span>
          </span>
          <ChevronRight size={14} />
        </button>
      ))}
    </div>
  )
}

export function StopReview({ issue }: { issue: Issue }) {
  const { p, run, busy } = usePanel()
  const [confirm, setConfirm] = useState(false)
  const [retried, setRetried] = useState(false)
  const active = by(p, issue.worker)?.run
  if (
    !issue.turn ||
    active?.turn !== issue.turn ||
    active.stopIssue !== issue.id ||
    !active.stop ||
    active.finishing
  )
    return <p role="status">Waiting for the latest turn status. Reopen the inbox to review current work.</p>
  const pending = busy || active.checkingStop
  function resolve(answer: 'Retry interrupt' | 'Detach for review') {
    setRetried(false)
    run('resolve', { id: issue.id, answer, expectedTurnId: issue.turn }, () => {
      if (answer === 'Retry interrupt') setRetried(true)
    })
  }
  return (
    <section className="rd-stack rd-tight" aria-label="Interrupt recovery">
      <p className="rd-muted">
        Retry checks this turn and requests an interrupt if needed. It cannot start a new turn.
      </p>
      {pending ? (
        <p role="status">Checking the current turn…</p>
      ) : (
        retried && <p role="status">Request sent. Waiting for the final turn status.</p>
      )}
      {confirm ? (
        <>
          <p className="rd-box rd-warn" role="alert">
            Codex may still be editing this checkout. Detaching releases the slot and files. Other agents may
            start work here. Pause the project first if you need to keep the queue on hold. Inspect the turn
            and checkout before resuming this agent.
          </p>
          <div className="rd-inline rd-wrap">
            <button className="rd-btn" disabled={pending} onClick={() => setConfirm(false)}>
              Keep waiting
            </button>
            <button className="rd-danger" disabled={pending} onClick={() => resolve('Detach for review')}>
              Confirm detach
            </button>
          </div>
        </>
      ) : (
        <div className="rd-inline rd-wrap">
          <button className="rd-primary" disabled={pending} onClick={() => resolve('Retry interrupt')}>
            <RotateCcw size={14} />
            Retry interrupt
          </button>
          <button className="rd-btn" disabled={pending} onClick={() => setConfirm(true)}>
            Detach for review
          </button>
        </div>
      )}
    </section>
  )
}
