import { ActionCommands, ActionOptions, ActionPurpose } from '../ProjectActions'
import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { FileCheck2, LoaderCircle, Play, Square, TriangleAlert } from 'lucide-react'
import type { Action, Attempt, Issue, Project, Task, DetailProps } from '../types'
import { by } from '../model'
import { finalCheck } from './attemptCheck'
import { CheckRepair } from './CheckRepair'
import { RunHistory } from './RunHistory'
import type { CheckAction, CheckPreview } from './types'
import './checks.css'

type Final = { issue: Issue; attempt: Attempt; busy: boolean }
type Props = { p: Project; task: Task; act: Action; final?: Final }

function validText(value: unknown) {
  return typeof value === 'string' && !!value.trim()
}

// The review must identify one complete command for each selectable fingerprint.
function validate(data: CheckPreview, worker: string, cwd?: string, final?: Final) {
  const revision = final?.issue.claudeChange || final?.attempt.after
  if (data?.worker !== worker || (cwd && data.cwd !== cwd))
    throw new Error('The assigned checkout changed. Review checks again.')
  if (
    data.finalReview !== final?.issue.id ||
    data.finalAttempt !== final?.attempt.id ||
    (final && (data.revision !== revision?.revision || data.branch !== revision?.branch))
  )
    throw new Error('The result or revision changed. Review checks again.')
  if (
    ![data.review, data.cwd, data.branch, data.revision].every(validText) ||
    !Array.isArray(data.actions) ||
    !Array.isArray(data.warnings) ||
    data.warnings.some((warning) => typeof warning !== 'string') ||
    data.actions.some(
      (a) =>
        !a ||
        (a.purpose !== undefined && (a.purpose !== 'check' || a.source !== 'relay.json')) ||
        (a.description !== undefined && (!a.purpose || !validText(a.description))) ||
        ![a.source, a.name, a.launch, a.fingerprint].every(validText) ||
        !Array.isArray(a.steps) ||
        a.steps.some((s) => !s || !validText(s.name) || typeof s.command !== 'string'),
    ) ||
    new Set(data.actions.map((a) => a.fingerprint)).size !== data.actions.length
  )
    throw new Error('The check preview is incomplete or ambiguous. Review checks again.')
  return data
}

function Review({
  preview,
  picker,
  agent,
  run,
  starting,
}: {
  preview: CheckPreview
  picker: RefObject<HTMLSelectElement | null>
  agent: string
  run: (action: CheckAction) => void
  starting: boolean
}) {
  const warning = useId()
  const [fingerprint, choose] = useState('')
  const action = preview.actions.find((a) => a.fingerprint === fingerprint)
  return (
    <>
      <dl className="tc-scope">
        <dt>Agent</dt>
        <dd>{agent}</dd>
        <dt>Checkout</dt>
        <dd>
          <code>{preview.cwd}</code>
        </dd>
        <dt>Branch</dt>
        <dd>
          <code>{preview.branch}</code>
        </dd>
        <dt>Revision</dt>
        <dd>
          <code>{preview.revision}</code>
        </dd>
      </dl>
      {preview.warnings.map((warning, i) => (
        <p key={i} className="rd-warn">
          {warning}
        </p>
      ))}
      {preview.actions.length ? (
        <label className="rd-field">
          Check to run
          <select
            ref={picker}
            aria-label="Check to run"
            value={fingerprint}
            onChange={(e) => choose(e.target.value)}
            disabled={starting}
          >
            <option value="">Choose a check…</option>
            <ActionOptions actions={preview.actions} />
          </select>
        </label>
      ) : (
        <p role="status">No checks found in relay.json or package.json.</p>
      )}
      {action && (
        <>
          <ActionPurpose action={action} />
          <ActionCommands action={action} className="tc-commands" />
          <div id={warning} className="rd-inline rd-box rd-callout tc-risk">
            <TriangleAlert size={15} aria-hidden />
            <p>
              This runs on your host and may change files or other data. Dependencies and ignored files are
              unverified.{' '}
              {preview.finalReview
                ? 'Once you run a check, the latest run must pass before you can accept this result.'
                : 'A pass can start work.'}
            </p>
          </div>
          <button
            type="button"
            className="rd-primary tc-start"
            aria-describedby={warning}
            disabled={starting}
            onClick={() => run(action)}
          >
            {starting ? <LoaderCircle className="rd-spin" size={14} /> : <Play size={14} />}
            {starting ? 'Starting…' : 'Run check'}
          </button>
        </>
      )}
    </>
  )
}

function Controls({ p, task, act, final, region }: Props & { region: RefObject<HTMLElement | null> }) {
  const picker = useRef<HTMLSelectElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef(false)
  const writing = useRef<HTMLTextAreaElement | null>(null)
  const [preview, setPreview] = useState<CheckPreview>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [receipt, setReceipt] = useState('')
  const lock = useRef(false)
  const owner = by(p, task.worker)
  const latest = (final ? final.issue : task).checkRuns?.at(-1)
  const running = latest?.status === 'running'
  const disabled = pending || !!final?.busy
  const reason = !final
    ? task.checkReason || 'This task requires a passing check in the assigned checkout.'
    : !latest
      ? 'Optional. Review the command before running it.'
      : finalCheck(p, final.issue, final.attempt)
        ? 'Passed. Relay will check the revision and command again when you accept.'
        : final.issue.claudeChange
          ? 'Run a passing check to accept this result, or cancel this task before another proposal.'
          : 'Run a passing check to accept this result, or send it back for changes.'
  // The launching button becomes disabled while the request runs. Park focus
  // on the stable region so a late reply cannot steal it from another field.
  useLayoutEffect(() => {
    if (!returnFocus.current || pending) return
    returnFocus.current = false
    const field = writing.current
    writing.current = null
    if (field && field === document.activeElement) {
      // Inserting the command picker above a feedback field can push the
      // caret below the viewport even when focus never moved.
      const rect = field.getBoundingClientRect()
      if (document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) !== field)
        field.scrollIntoView({ block: 'center', inline: 'nearest' })
    }
    if (document.activeElement !== region.current) return
    const next = picker.current ?? trigger.current
    if (next && !next.disabled) {
      next.focus({ preventScroll: true })
      next.scrollIntoView({ block: 'center', inline: 'nearest' })
    }
  }, [pending, preview, region])
  function closePreview() {
    region.current?.focus({ preventScroll: true })
    returnFocus.current = true
    setPreview(undefined)
  }

  // The parent remounts these controls when the assignment or latest run
  // changes. A late response belongs to its old review only.
  async function request(action: 'review' | 'stop' | CheckAction) {
    if (lock.current || receipt || disabled) return
    lock.current = true
    region.current?.focus({ preventScroll: true })
    returnFocus.current = action === 'review'
    setPending(true)
    setError('')
    const target = { task: task.id, ...(final && { finalReview: final.issue.id }) }
    try {
      if (action === 'stop' && running) {
        await act('stopCheck', { ...target, run: latest.id })
        setReceipt('Stop requested. Waiting for the check to finish.')
      } else if (action === 'review' && !running) {
        const result = await act('checkPreview', {
          ...target,
          ...(final && { finalAttempt: final.attempt.id }),
        })
        setPreview(
          validate(result, task.worker, final?.issue.claudeChange?.cwd || owner?.cwd || p.cwd, final),
        )
      } else if (typeof action !== 'string' && preview && !running) {
        await act('runCheck', { ...target, review: preview.review, fingerprint: action.fingerprint })
        setPreview(undefined)
        setReceipt('Check requested. Waiting for the project to update.')
      }
    } catch (err) {
      setPreview(undefined)
      setError(err instanceof Error ? err.message : 'Could not confirm the request. Check the latest status.')
    } finally {
      const field = document.activeElement
      if (
        action === 'review' &&
        field instanceof HTMLTextAreaElement &&
        region.current?.closest('.rd')?.contains(field)
      ) {
        const rect = field.getBoundingClientRect()
        if (document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === field)
          writing.current = field
      }
      setPending(false)
      lock.current = false
    }
  }

  return (
    <>
      <div className="rd-inline rd-space rd-wrap">
        <span className="rd-inline rd-name">
          <FileCheck2 size={16} />
          {final ? 'Final check' : 'Required check'}
        </span>
        {!receipt &&
          (running ? (
            <button
              type="button"
              className="rd-danger rd-mini"
              onClick={() => request('stop')}
              disabled={disabled}
            >
              <Square size={12} /> {pending ? 'Stopping…' : 'Stop check'}
            </button>
          ) : preview ? (
            <button
              type="button"
              className="rd-link"
              disabled={disabled}
              ref={trigger}
              onClick={closePreview}
            >
              Close review
            </button>
          ) : (
            <button
              type="button"
              className="rd-btn rd-mini"
              title="Read available commands without running them"
              ref={trigger}
              onClick={() => request('review')}
              disabled={disabled}
            >
              {pending && <LoaderCircle className="rd-spin" size={14} />}
              {pending ? 'Reading…' : final ? 'Verify final revision' : 'Review checks'}
            </button>
          ))}
      </div>
      {receipt ? (
        <p className="rd-muted" role="status">
          {receipt}
        </p>
      ) : (
        !running &&
        reason !== latest?.reason && (
          <p className="rd-muted" role={final ? 'status' : undefined}>
            {reason}
          </p>
        )
      )}
      {error && (
        <p className="rd-warn" role="alert">
          {error}
        </p>
      )}
      {preview && (
        <Review
          preview={preview}
          picker={picker}
          agent={owner?.name || preview.worker}
          starting={disabled}
          run={request}
        />
      )}
    </>
  )
}

export function TaskChecks({
  p,
  task,
  act,
  final,
  focusRun,
  open,
}: Props & { focusRun?: string; open?: DetailProps['open'] }) {
  const region = useRef<HTMLElement>(null)
  const runs = (final ? final.issue : task).checkRuns || []
  const latest = runs.at(-1)
  const waiting = !final && task.requireCheck && task.status === 'waiting'
  const owner = by(p, task.worker)
  const controls = !p.demo && (final || waiting || latest?.status === 'running')
  const waitingForReports = waiting && task.checkWaitingForReports && latest?.status !== 'running'
  if (!controls && !runs.length) return null
  const scope = JSON.stringify([
    p.id,
    p.cwd,
    p.branch,
    task.id,
    task.at,
    task.worker,
    owner?.cwd,
    owner?.branch,
    owner?.archived,
    'checkGeneration' in task && task.checkGeneration,
    task.title,
    task.deps,
    task.codeDeps,
    task.decisionRefs,
    task.checkReason,
    final && [
      task.assignmentVersion,
      final.issue.id,
      final.issue.at,
      final.issue.result,
      final.issue.claudeChange?.revision,
      final.attempt.id,
      final.attempt.turn,
      final.attempt.after?.branch,
      final.attempt.after?.revision,
    ],
    latest?.id,
    latest?.status,
  ])
  return (
    <section
      className="rd-box rd-outline tc-checks"
      ref={region}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.repeat && event.key === 'Enter' && event.target instanceof HTMLButtonElement)
          event.preventDefault()
      }}
      aria-label={final ? 'Final revision checks' : 'Task checks'}
    >
      {controls && waitingForReports ? (
        <p className="rd-muted" role="status">
          Waiting for delegated work to finish. You can review and run the required check when the reports
          arrive.
        </p>
      ) : controls ? (
        <Controls key={scope} region={region} p={p} task={task} act={act} final={final} />
      ) : (
        <span className="rd-inline rd-name">
          <FileCheck2 size={16} />
          Check history
        </span>
      )}
      <RunHistory
        key={JSON.stringify([p.id, task.id, focusRun, final?.issue.id])}
        p={p}
        runs={runs}
        focusRun={focusRun}
      >
        {!final && open && <CheckRepair p={p} task={task} act={act} open={open} />}
      </RunHistory>
    </section>
  )
}
