import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { CheckCircle2, CircleHelp, GitCompare, RefreshCw, TriangleAlert } from 'lucide-react'
import { canCompareCheckouts, checkoutObservation } from '../../server/move-source.mjs'
import { timestamp } from '../../server/attempt-evidence.mjs'
import { unique } from '../records'
import type { Revision, Task, Worker } from '../types'
import { usePanel } from './context'
import './move-checkout.css'

type Scope = {
  task: string
  attempt: string
  worker: string
  expectedWorker: string
  expectedOwner: string
  expectedAssignmentVersion: string
}
type Observation = { branch: string; revision: string; dirty: boolean }
type Inclusion = 'included' | 'missing' | 'unknown'
type Changes = { revision: string; files: string[]; count: number }
type Option = Changes & { binding: string }
export type CommitChoice = { attempt: string; revision: string; binding: string }
export type CommitPicker = {
  choice?: CommitChoice
  choose: (choice?: CommitChoice) => void
  visible: (bindings: string[]) => void
}
type Comparison = Scope & {
  requirements?: Option[]
  observedAt: number
  source: Observation
  target: Observation
  recorded?: Observation
  recordedInTarget: Inclusion
  sourceInTarget: Inclusion
}

function valid(row?: Revision): row is Observation {
  return !!checkoutObservation(row)
}

function matches(data: Comparison, scope: Scope, after?: Revision) {
  const record = data?.recorded
  return (
    data?.task === scope.task &&
    data.attempt === scope.attempt &&
    data.worker === scope.worker &&
    data.expectedWorker === scope.expectedWorker &&
    data.expectedOwner === scope.expectedOwner &&
    data.expectedAssignmentVersion === scope.expectedAssignmentVersion &&
    timestamp(data.observedAt) &&
    valid(data.source) &&
    valid(data.target) &&
    ['included', 'missing', 'unknown'].includes(data.sourceInTarget) &&
    (record === undefined
      ? data.recordedInTarget === 'unknown'
      : valid(record) &&
        valid(after) &&
        record.revision === after.revision &&
        record.branch === after.branch &&
        record.dirty === after.dirty &&
        ['included', 'missing', 'unknown'].includes(data.recordedInTarget))
  )
}

const inclusion = {
  included: { icon: CheckCircle2, label: 'Commit included in destination' },
  missing: { icon: TriangleAlert, label: 'Commit missing from destination' },
  unknown: { icon: CircleHelp, label: 'Commit ancestry unknown' },
}

function Checkout({ label, row, status }: { label: string; row: Observation; status?: Inclusion }) {
  const history = status && inclusion[status]
  return (
    <div>
      <strong>{label}</strong> · <bdi>{row.branch}</bdi>
      <code dir="ltr">{row.revision}</code>
      {history && (
        <div className="rd-ancestry" data-state={status}>
          <history.icon size={13} aria-hidden />
          {history.label}
        </div>
      )}
      <div className="rd-muted">{row.dirty ? 'Uncommitted changes' : 'Clean'}</div>
    </div>
  )
}

export function CommitFiles({ changes }: { changes: Changes }) {
  return (
    <details className="rd-commit-files">
      <summary>
        Committed changes · {changes.count} {changes.count === 1 ? 'file' : 'files'}
      </summary>
      <p className="rd-muted">
        Source changes since the common ancestor. Later edits to these files can block verification.
      </p>
      {changes.files.map((path) => (
        <code className="rd-copy" key={path} dir="ltr">
          {/[\x00-\x1f\x7f]/.test(path) ? JSON.stringify(path) : path}
        </code>
      ))}
      {changes.count > changes.files.length && (
        <p>{changes.count - changes.files.length} more paths not shown</p>
      )}
    </details>
  )
}

function options(data?: Comparison) {
  if (!Array.isArray(data?.requirements) || data.requirements.length > 2) return []
  return data.requirements.filter(
    (item) =>
      item &&
      ((data.recordedInTarget === 'missing' && item.revision === data.recorded?.revision) ||
        (data.sourceInTarget === 'missing' && item.revision === data.source.revision)) &&
      typeof item.binding === 'string' &&
      /^[a-f0-9]{64}$/.test(item.binding) &&
      Number.isSafeInteger(item.count) &&
      item.count > 0 &&
      Array.isArray(item.files) &&
      item.files.length <= Math.min(12, item.count) &&
      item.files.every((path) => typeof path === 'string' && path.length <= 512),
  )
}

function Compare({ scope, after, picker }: { scope: Scope; after?: Revision; picker?: CommitPicker }) {
  const { act, busy } = usePanel()
  const group = useId()
  const [result, setResult] = useState<Comparison | 'loading' | 'failed'>()
  const request = useRef(0)
  useEffect(() => {
    // Returning from another tab must not revive an old observation or pending read.
    function invalidate() {
      request.current++
      setResult(undefined)
    }
    document.addEventListener('visibilitychange', invalidate)
    return () => {
      request.current++
      document.removeEventListener('visibilitychange', invalidate)
    }
  }, [])
  const loading = result === 'loading'
  async function compare() {
    if (busy || loading || document.hidden) return
    const ticket = ++request.current
    setResult('loading')
    try {
      const data = await act('readMoveCheckout', scope)
      if (ticket === request.current) setResult(matches(data, scope, after) ? data : 'failed')
    } catch {
      if (ticket === request.current) setResult('failed')
    }
  }
  const data = typeof result === 'object' ? result : undefined
  const observed = data && new Date(data.observedAt)
  const visible = picker?.visible
  // A refresh, tab switch or remount must never turn an opted-in move into
  // an ordinary one. Keep the selection blocked until it is visible again.
  useLayoutEffect(() => {
    if (!visible || !data) return
    visible(options(data).map((o) => o.binding))
    return () => visible([])
  }, [visible, data])
  const choices = options(data)
  return (
    <section className="rd-move-checkout" aria-label="Checkout comparison">
      <button type="button" className="rd-link" onClick={compare} aria-disabled={busy || loading}>
        {data ? <RefreshCw size={14} aria-hidden /> : <GitCompare size={14} aria-hidden />}
        {loading ? 'Comparing checkouts…' : data ? 'Refresh comparison' : 'Compare checkouts'}
      </button>
      {result === 'failed' && (
        <p role="alert" className="rd-warn">
          Couldn’t compare these checkouts. Refresh the task and try again.
        </p>
      )}
      {data && observed && (
        <div className="rd-stack rd-tight">
          <p className="rd-muted">
            Observed <time dateTime={observed.toISOString()}>{observed.toLocaleString()}</time>
          </p>
          {data.recorded ? (
            <Checkout label="End of last attempt" row={data.recorded} status={data.recordedInTarget} />
          ) : (
            <p className="rd-muted">No final checkout observation for the last attempt.</p>
          )}
          <Checkout label="Current source" row={data.source} status={data.sourceInTarget} />
          <Checkout label="Destination" row={data.target} />
          {picker && choices.length > 0 && (
            <div className="rd-stack rd-tight">
              <strong>Before the next attempt</strong>
              <p>
                Optionally require one missing commit in <bdi>{data.target.branch}</bdi>. After reassignment,
                integrate it yourself. Relay verifies the commit and files on a clean checkout before
                starting.
              </p>
              {choices.map((option) => (
                <div key={option.binding}>
                  <label className="rd-check">
                    <input
                      type={choices.length > 1 ? 'radio' : 'checkbox'}
                      name={group}
                      disabled={busy}
                      checked={picker.choice?.binding === option.binding}
                      onChange={(e) =>
                        picker.choose(
                          e.target.checked
                            ? { attempt: scope.attempt, revision: option.revision, binding: option.binding }
                            : undefined,
                        )
                      }
                    />
                    <span>
                      Require{' '}
                      {option.revision === data.recorded?.revision ? 'last attempt' : 'current source'} commit{' '}
                      <code>{option.revision}</code>
                    </span>
                  </label>
                  <CommitFiles changes={option} />
                </div>
              ))}
            </div>
          )}
          {picker &&
            !choices.length &&
            (data.recordedInTarget === 'missing' || data.sourceInTarget === 'missing') && (
              <p className="rd-muted">No verifiable file changes for a commit requirement.</p>
            )}
          <p className="rd-muted">
            Reassigning won’t transfer local edits. Inclusion shows Git ancestry only. It doesn’t prove file
            contents or authorship, or replace required checks.
          </p>
        </div>
      )}
    </section>
  )
}

export function MoveCheckout({
  task,
  from,
  to,
  picker,
}: {
  task: Task
  from: Worker
  to: Worker
  picker?: CommitPicker
}) {
  const { p, foreground } = usePanel()
  const source = from.cwd || p.cwd
  const target = to.cwd || p.cwd
  const attempt = task.attempts?.at(-1)
  if (
    foreground === false ||
    p.activityStale ||
    p.storageHold ||
    !unique(p.workers, from.id) ||
    !unique(p.workers, to.id) ||
    !unique(p.tasks, task.id) ||
    !task.assignmentVersion?.trim() ||
    !to.missionVersion?.trim() ||
    !attempt ||
    !canCompareCheckouts(p, task, from, to)
  )
    return null
  const scope = {
    task: task.id,
    attempt: attempt.id,
    worker: to.id,
    expectedWorker: from.id,
    expectedOwner: to.missionVersion,
    expectedAssignmentVersion: task.assignmentVersion,
  }
  // Remount even on A → B → A. Only the six identifiers above leave the UI.
  const key = JSON.stringify([
    p.id,
    p.cwd,
    p.branch,
    scope,
    source,
    target,
    from.branch,
    to.branch,
    from.accountId,
    to.accountId,
    task.status,
    attempt.endedAt,
    attempt.after,
  ])
  return <Compare key={key} scope={scope} after={attempt.after} picker={picker} />
}
