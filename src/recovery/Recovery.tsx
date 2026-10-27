import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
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
import type { Action, Attempt, Issue } from '../types'
import { OriginalResult, type OriginalTask } from './OriginalResult'
import './recovery.css'

type Props = {
  onHold?: (hold: boolean) => void
  stop?: Issue['stop']
  direct?: boolean
  act: Action
  worker: string
  attempt: Attempt
  task?: string
  message?: string
  submissionKey?: string
  openConversation?: () => void
  original?: OriginalTask
  locked?: boolean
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
  startMatch?: 'completed' | 'failed' | 'interrupted'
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

function useHold(hold: boolean, onHold?: Props['onHold']) {
  useLayoutEffect(() => {
    onHold?.(hold)
    return () => onHold?.(false)
  }, [hold, onHold])
}

export function PreviousActivity({
  unavailable,
  again,
  direct,
  onHold,
}: Pick<Props, 'direct' | 'onHold'> & { unavailable?: boolean; again?: boolean }) {
  useHold(!!unavailable, onHold)
  return (
    <p role="status">
      <strong>Codex previously reported this thread as active.</strong>{' '}
      {unavailable ? 'Inspect the original thread in Codex. ' : !again && 'Use “Check turn” for an update. '}
      {direct ? 'Task changes' : 'Resume and Dismiss'} require an idle thread and a confirmed end to this
      turn.
    </p>
  )
}

function Check(props: Props) {
  const { act, worker, attempt, task, message, onHold, stop, direct, original, locked } = props
  const submission = !attempt.turn
  const summaryId = useId()
  const conversation = useRef<HTMLButtonElement>(null)
  const checkedFromButton = useRef(false)
  const [latest, setLatest] = useState<{ report?: Report; afterActivity: boolean }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = latest?.report?.state === 'active' || !!latest?.report?.threadActive
  // The first active observation from another tab supersedes earlier history.
  // A subsequent Check turn can report an end without clearing the server hold.
  const report = stop?.active && !latest?.afterActivity && !active ? undefined : latest?.report
  // An unavailable retry must not erase a positive result while a snapshot
  // is still in flight. Only a matching terminal report clears this local hold.
  const observed = !!stop && (!!stop.active || active || !!latest?.afterActivity)
  const previous = observed && !active && (!report || report.state === 'unknown')
  useHold(busy || active || previous, onHold)
  async function check(event: MouseEvent<HTMLButtonElement>) {
    if (busy) return
    checkedFromButton.current = event.currentTarget === document.activeElement
    setBusy(true)
    setLatest({ afterActivity: observed })
    setError('')
    try {
      const result: Report = await act('readRecovery', {
        worker,
        attempt: attempt.id,
        ...(task ? { task } : { message }),
      })
      if (result?.attempt !== attempt.id || result.turn !== attempt.turn)
        throw new Error('The recorded turn changed. Reopen the assignment to check it.')
      // A submission check can only report a historical observation. Never
      // upgrade it into turn evidence or expose files, replies or review actions.
      if (
        submission &&
        (result.state !== 'unknown' ||
          result.reply !== undefined ||
          !Array.isArray(result.files) ||
          result.files.length ||
          typeof result.summary !== 'string' ||
          !Number.isSafeInteger(result.checkedAt) ||
          (result.threadActive !== undefined && typeof result.threadActive !== 'boolean') ||
          typeof result.truncated !== 'boolean' ||
          ((result.threadActive || result.truncated) && result.startMatch !== undefined) ||
          (result.startMatch !== undefined &&
            !['completed', 'failed', 'interrupted'].includes(result.startMatch)))
      )
        throw new Error('The submission could not be verified. Check again.')
      setLatest({ report: result, afterActivity: observed })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not check the turn. Try again.')
    } finally {
      setBusy(false)
    }
  }
  const [title, Icon] = report ? labels[report.state] : (['Codex history', History] as const)
  const checkLabel = submission ? 'Check submission' : 'Check turn'
  const limited = submission && report?.truncated && !active
  // The limit replaces the focused check button. Leaving focus on the
  // document would send Tab back to the start of the dialog.
  useLayoutEffect(() => {
    if (limited && checkedFromButton.current && document.activeElement === document.body)
      conversation.current?.focus()
  }, [limited])
  const heading = !submission
    ? title
    : report?.startMatch
      ? 'Matching Codex turn · ' + report.startMatch
      : report || error
        ? 'Submission unconfirmed'
        : 'Start not acknowledged'
  const history = report && (
    <>
      <p id={summaryId}>{report.summary}</p>
      {active && stop && (
        <p className="rd-name">
          {report.state !== 'active' && 'The thread was active at this check. '}
          Use “Check again” once the thread is idle.
        </p>
      )}
      {!stop && report.threadActive && report.state !== 'active' && (
        <p className="rd-name">This thread is active. Wait for it to stop before retrying.</p>
      )}
      {observed && !active && !previous && <p>Relay rechecks the turn and thread before releasing work.</p>}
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
      {!submission && report.truncated && (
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
      {submission && props.openConversation && (
        <div>
          <button
            type="button"
            className="rd-link"
            ref={conversation}
            aria-describedby={summaryId}
            disabled={locked}
            onClick={props.openConversation}
          >
            Open original conversation
          </button>
        </div>
      )}
    </>
  )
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
          {heading}
        </span>
        {!limited && (
          <button type="button" className="rd-btn rd-mini" onClick={check} disabled={busy || locked}>
            {busy ? (
              <LoaderCircle className="rd-spin" aria-hidden size={13} />
            ) : (
              <RefreshCw aria-hidden size={13} />
            )}
            {busy ? 'Checking…' : report || error ? 'Check again' : checkLabel}
          </button>
        )}
      </div>
      {submission && (
        <p>
          {attempt.moveNote
            ? 'Check whether Codex recorded the assignment and note together.'
            : 'Relay didn’t receive a turn ID. Resume could repeat work. Inspect the checkout before retrying.'}
          {report?.startMatch && ' This history match doesn’t change the task or verify its result.'}
        </p>
      )}
      {previous && <PreviousActivity direct={direct} again={busy || !!report || !!error} />}
      {error ? (
        <p role="alert" className="rd-warn">
          {error}
        </p>
      ) : report ? (
        original && report.state === 'completed' && report.threadActive === false ? (
          <OriginalResult source={original}>{history}</OriginalResult>
        ) : (
          history
        )
      ) : (
        !submission &&
        !previous && <p className="rd-muted">Read the last turn’s status without restarting work.</p>
      )}
    </section>
  )
}

export default function Recovery(props: Props) {
  const { worker, attempt, task, message } = props
  if (!attempt.turn && props.stop?.active)
    return <PreviousActivity unavailable direct={props.direct} onHold={props.onHold} />
  if (!attempt.turn && !props.submissionKey)
    return (
      <p className="rd-inline rd-muted">
        <CircleHelp aria-hidden size={15} />
        No turn ID was saved. Inspect the checkout before retrying.
      </p>
    )
  // Drop even in-flight results when the same panel switches attempts.
  const key = props.submissionKey ?? JSON.stringify([worker, task, message, attempt.id, attempt.turn])
  return <Check key={key} {...props} />
}
