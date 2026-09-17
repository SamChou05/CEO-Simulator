import { ActionCommands, ActionOptions, ActionPurpose } from '../ProjectActions'
import { useId, useRef, useState } from 'react'
import { FileCheck2, LoaderCircle, Play, Square, TriangleAlert } from 'lucide-react'
import type { Action, Project, Task, DetailProps } from '../types'
import { by } from '../model'
import { CheckRepair } from './CheckRepair'
import { RunHistory } from './RunHistory'
import type { CheckAction, CheckPreview } from './types'
import './checks.css'

type Props = { p: Project; task: Task; act: Action }

function validText(value: unknown) {
  return typeof value === 'string' && !!value.trim()
}

// The review must identify one complete command for each selectable fingerprint.
function validate(data: CheckPreview, worker: string, cwd?: string) {
  if (data?.worker !== worker || (cwd && data.cwd !== cwd))
    throw new Error('The assigned checkout changed. Review checks again.')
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
  agent,
  run,
  starting,
}: {
  preview: CheckPreview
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
            autoFocus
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
              unverified. A pass can start work.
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

function Controls({ p, task, act }: Props) {
  const [preview, setPreview] = useState<CheckPreview>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [receipt, setReceipt] = useState('')
  const lock = useRef(false)
  const owner = by(p, task.worker)
  const latest = task.checkRuns?.at(-1)
  const running = latest?.status === 'running'
  const reason = task.checkReason || 'This task requires a passing check in the assigned checkout.'
  // The parent remounts these controls when the assignment or latest run
  // changes. A late response belongs to its old review only.
  async function request(action: 'review' | 'stop' | CheckAction) {
    if (lock.current || receipt) return
    lock.current = true
    setPending(true)
    setError('')
    try {
      if (action === 'stop' && running) {
        await act('stopCheck', { task: task.id, run: latest.id })
        setReceipt('Stop requested. Waiting for the check to finish.')
      } else if (action === 'review' && !running) {
        const result = await act('checkPreview', { task: task.id })
        setPreview(validate(result, task.worker, owner?.cwd || p.cwd))
      } else if (typeof action !== 'string' && preview && !running) {
        await act('runCheck', { task: task.id, review: preview.review, fingerprint: action.fingerprint })
        setPreview(undefined)
        setReceipt('Check requested. Waiting for the project to update.')
      }
    } catch (err) {
      setPreview(undefined)
      setError(err instanceof Error ? err.message : 'Could not confirm the request. Check the latest status.')
    } finally {
      setPending(false)
      lock.current = false
    }
  }

  return (
    <>
      <div className="rd-inline rd-space rd-wrap">
        <span className="rd-inline rd-name">
          <FileCheck2 size={16} />
          Required check
        </span>
        {!receipt &&
          (running ? (
            <button
              type="button"
              className="rd-danger rd-mini"
              onClick={() => request('stop')}
              disabled={pending}
            >
              <Square size={12} /> {pending ? 'Stopping…' : 'Stop check'}
            </button>
          ) : preview ? (
            <button
              type="button"
              className="rd-link"
              disabled={pending}
              onClick={() => setPreview(undefined)}
            >
              Close review
            </button>
          ) : (
            <button
              type="button"
              className="rd-btn rd-mini"
              title="Read available commands without running them"
              onClick={() => request('review')}
              disabled={pending}
            >
              {pending && <LoaderCircle className="rd-spin" size={14} />}
              {pending ? 'Reading…' : 'Review checks'}
            </button>
          ))}
      </div>
      {receipt ? (
        <p className="rd-muted" role="status">
          {receipt}
        </p>
      ) : (
        !running && reason !== latest?.reason && <p className="rd-muted">{reason}</p>
      )}
      {error && (
        <p className="rd-warn" role="alert">
          {error}
        </p>
      )}
      {preview && (
        <Review preview={preview} agent={owner?.name || preview.worker} starting={pending} run={request} />
      )}
    </>
  )
}

export function TaskChecks({
  p,
  task,
  act,
  focusRun,
  open,
}: Props & { focusRun?: string; open?: DetailProps['open'] }) {
  const runs = task.checkRuns || []
  const latest = runs.at(-1)
  const waiting = task.requireCheck && task.status === 'waiting'
  const owner = by(p, task.worker)
  const controls = !p.demo && (waiting || latest?.status === 'running')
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
    latest?.id,
    latest?.status,
  ])
  return (
    <section className="rd-box rd-outline tc-checks" aria-label="Task checks">
      {controls && waitingForReports ? (
        <p className="rd-muted" role="status">
          Waiting for delegated work to finish. You can review and run the required check when the reports
          arrive.
        </p>
      ) : controls ? (
        <Controls key={scope} p={p} task={task} act={act} />
      ) : (
        <span className="rd-inline rd-name">
          <FileCheck2 size={16} />
          Check history
        </span>
      )}
      <RunHistory key={JSON.stringify([p.id, task.id, focusRun])} p={p} runs={runs} focusRun={focusRun}>
        {open && <CheckRepair p={p} task={task} act={act} open={open} />}
      </RunHistory>
    </section>
  )
}
