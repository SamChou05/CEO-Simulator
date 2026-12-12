import { useLayoutEffect, useState } from 'react'
import {
  Activity,
  CircleCheck,
  CircleHelp,
  CirclePause,
  CircleX,
  History,
  LoaderCircle,
  RefreshCw,
} from 'lucide-react'
import type { Action, Attempt } from '../types'
import './recovery.css'

type Props = {
  onHold?: (hold: boolean) => void
  act: Action
  worker: string
  attempt: Attempt
  task?: string
  message?: string
}

const labels = {
  completed: ['Turn completed', CircleCheck],
  active: ['Still running', Activity],
  interrupted: ['Turn interrupted', CirclePause],
  failed: ['Turn failed', CircleX],
  unknown: ['Outcome unknown', CircleHelp],
} as const

type Report = {
  state: keyof typeof labels
  summary: string
  attempt: string
  turn?: string
  checkedAt: number
  startedAt?: number
  completedAt?: number
  threadActive?: boolean
  reply?: string
  files: string[]
  truncated: boolean
}

function date(at: number) {
  return new Date(at).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function Check({ act, worker, attempt, task, message, onHold }: Props) {
  const [report, setReport] = useState<Report>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // A stop review can release queued work even when the user dismisses it.
  const hold = busy || report?.state === 'active' || !!report?.threadActive
  useLayoutEffect(() => {
    onHold?.(hold)
    return () => onHold?.(false)
  }, [hold, onHold])
  async function check() {
    if (busy) return
    setBusy(true)
    setReport(undefined)
    setError('')
    try {
      const result: Report = await act('readRecovery', {
        worker,
        attempt: attempt.id,
        ...(task ? { task } : { message }),
      })
      if (result?.attempt !== attempt.id || result.turn !== attempt.turn)
        throw new Error('The recorded turn changed. Reopen the assignment to check it.')
      setReport(result)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not check the turn. Try again.')
    } finally {
      setBusy(false)
    }
  }
  const [title, Icon] = report ? labels[report.state] : (['Codex history', History] as const)
  return (
    <section
      className="rd-box rd-recovery"
      aria-label="Turn recovery"
      aria-busy={busy}
      data-state={report?.state}
    >
      <div className="rd-inline rd-wrap rd-space">
        <span className="rd-inline rd-name" role="status">
          <Icon aria-hidden size={15} />
          {title}
        </span>
        <button type="button" className="rd-btn rd-mini" onClick={check} disabled={busy}>
          {busy ? (
            <LoaderCircle className="rd-spin" aria-hidden size={13} />
          ) : (
            <RefreshCw aria-hidden size={13} />
          )}
          {busy ? 'Checking…' : report || error ? 'Check again' : 'Check turn'}
        </button>
      </div>
      {error ? (
        <p role="alert" className="rd-warn">
          {error}
        </p>
      ) : report ? (
        <>
          <p>{report.summary}</p>
          {report.threadActive && report.state !== 'active' && (
            <p className="rd-name">This thread is active. Wait for it to stop before retrying.</p>
          )}
          {report.reply && (
            <div className="recovery-reply" role="region" aria-label="Last Codex reply" tabIndex={0}>
              {report.reply}
            </div>
          )}
          {!!report.files.length && (
            <details>
              <summary>Files changed ({report.files.length})</summary>
              {report.files.map((file) => (
                <code key={file}>{file}</code>
              ))}
            </details>
          )}
          {report.truncated && (
            <span className="rd-muted">Some history details are unavailable or omitted.</span>
          )}
          <span className="rd-muted">
            {report.completedAt
              ? 'Ended ' + date(report.completedAt) + ' · '
              : report.startedAt
                ? 'Started ' + date(report.startedAt) + ' · '
                : ''}
            Checked {date(report.checkedAt)}
          </span>
        </>
      ) : (
        <p className="rd-muted">Read the last turn’s status without restarting work.</p>
      )}
    </section>
  )
}

export default function Recovery(props: Props) {
  const { worker, attempt, task, message } = props
  if (!attempt.turn)
    return (
      <p className="rd-inline rd-muted">
        <CircleHelp aria-hidden size={15} />
        No turn ID was saved. Inspect the checkout before retrying.
      </p>
    )
  // Drop even in-flight results when the same panel switches attempts.
  return <Check key={JSON.stringify([worker, task, message, attempt.id, attempt.turn])} {...props} />
}
