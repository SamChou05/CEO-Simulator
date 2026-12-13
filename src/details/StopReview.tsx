import { unsentQuestion } from '../../server/message-source.mjs'
import { useState } from 'react'
import { ChevronRight, RotateCcw } from 'lucide-react'
import { unique } from '../records'
import type { Issue, Message, Project, Task } from '../types'
import { label } from '../model'
import { liveStop } from '../attention/decisions.mjs'
import { usePanel } from './context'

export { liveStop }

// A recovery notice belongs to this interruption. Never use the old
// destination as a selection, even if that agent is still available.
export function pausedMove(p: Project, task?: Task) {
  if (!task || !['failed', 'interrupted'].includes(task.status) || unique(p.tasks, task.id) !== task) return
  const matches = p.issues.filter(
    (i) => !i.closed && i.kind === task.status && i.task === task.id && i.worker === task.worker,
  )
  const [issue] = matches
  if (matches.length !== 1 || unique(p.issues, issue.id) !== issue) return
  const stop = issue.stop
  if (stop?.reviewBrief !== true || stop.kind !== 'reassign' || !stop.move || stop.move === task.worker)
    return
  const last = task.attempts?.at(-1)
  if (('attempt' in stop && stop.attempt !== last?.id) || ('turn' in stop && stop.turn !== last?.turn)) return
  return issue
}

export function PausedMoveNotice({ inbox, unavailable }: { inbox?: boolean; unavailable?: boolean }) {
  return (
    <div className="rd-box rd-callout rd-tight" role="status">
      <strong>Reassignment paused. Shared guidance changed.</strong>
      <p>
        Resume keeps the original agent.{' '}
        {inbox
          ? 'Open the task below to reassign it and review the latest brief and decisions.'
          : unavailable
            ? 'Reassignment is currently unavailable.'
            : 'Choose Reassign, select an agent, then preview the shared brief and decisions.'}
      </p>
    </div>
  )
}

// Before recovery creates an explicit hold list, the live stop itself
// holds this worker's unsent questions for this assignment.
export function holdsQuestion(p: Project, issue: Issue, m: Message) {
  return (
    !issue.closed &&
    !!m.task &&
    m.task === issue.task &&
    m.from === issue.worker &&
    unsentQuestion(p, m) &&
    (issue.kind === 'stop' ? !!liveStop(p, issue) : !!issue.stop?.questions.includes(m.id))
  )
}

export function HeldQuestions({ issue }: { issue: Issue }) {
  const { p, open } = usePanel()
  if (issue.closed || (!issue.stop && issue.kind !== 'stop')) return null
  const questions = p.messages.filter((m) => holdsQuestion(p, issue, m))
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

export function StopOutcome({ issue }: { issue: Issue }) {
  const { p, open } = usePanel()
  // Recovery gets a separate issue ID. Never follow an older receipt to
  // recovery for a later attempt of the same assignment.
  const record = issue.task
    ? p.tasks.find((t) => t.id === issue.task)
    : p.messages.find((m) => m.id === issue.message)
  const last = record?.attempts?.at(-1)
  const reviews =
    issue.turn && last?.turn === issue.turn && last.worker === issue.worker
      ? p.issues.filter(
          (i) =>
            !i.closed &&
            i.stop &&
            i.worker === issue.worker &&
            i.task === issue.task &&
            i.message === issue.message &&
            i.at >= issue.at,
        )
      : []
  return (
    <div className="rd-stack rd-tight">
      <strong role="status">{issue.closed}</strong>
      {reviews.length === 1 && (
        <button type="button" className="rd-btn" onClick={() => open({ kind: 'issue', id: reviews[0].id })}>
          Open recovery <ChevronRight size={14} />
        </button>
      )}
      {issue.reason && (
        <details className="rd-output">
          <summary>Earlier stop notice</summary>
          <p className="rd-copy">{issue.reason}</p>
        </details>
      )}
    </div>
  )
}

export function StopReview({ issue }: { issue: Issue }) {
  const { p, foreground } = usePanel()
  const active = liveStop(p, issue)
  if (!active)
    return <p role="status">Waiting for the latest turn status. Reopen the inbox to review current work.</p>
  // A retry in another tab can change the evidence without replacing the
  // issue or turn. Require fresh consent even if the check is later refused.
  const key = JSON.stringify([
    active.key,
    issue.stopRevision,
    active.checkingStop,
    issue.reason,
    !!p.paused,
    foreground === false,
  ])
  return <StopControls key={key} issue={issue} checking={!!active.checkingStop} />
}

function StopControls({ issue, checking }: { issue: Issue; checking: boolean }) {
  const { run, busy, foreground } = usePanel()
  const [confirm, setConfirm] = useState(false)
  const [retried, setRetried] = useState(false)
  const pending = busy || checking
  const disabled = pending || foreground === false
  function resolve(answer: 'Retry interrupt' | 'Detach for review') {
    if (disabled) return
    setConfirm(false)
    setRetried(false)
    run(
      'resolve',
      { id: issue.id, answer, expectedTurnId: issue.turn, expectedStopRevision: issue.stopRevision ?? 0 },
      () => {
        if (answer === 'Retry interrupt') setRetried(true)
      },
    )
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
            <button autoFocus className="rd-btn" disabled={disabled} onClick={() => setConfirm(false)}>
              Keep waiting
            </button>
            <button className="rd-danger" disabled={disabled} onClick={() => resolve('Detach for review')}>
              Confirm detach
            </button>
          </div>
        </>
      ) : (
        <div className="rd-inline rd-wrap">
          <button className="rd-primary" disabled={disabled} onClick={() => resolve('Retry interrupt')}>
            <RotateCcw size={14} />
            Retry interrupt
          </button>
          <button className="rd-btn" disabled={disabled} onClick={() => setConfirm(true)}>
            Detach for review
          </button>
        </div>
      )}
    </section>
  )
}
