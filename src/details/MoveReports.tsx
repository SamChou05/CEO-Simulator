import { useState } from 'react'
import { prerequisiteReports, reportId, sourceAttempt } from '../../server/prerequisite-reports.mjs'
import { unique } from '../records'
import type { Project, Task, Worker } from '../types'
import { usePanel } from './context'
import './move-contents.css'

export type ReportSelection = { scope: string; omitted: string[] }
export type ReportPicker = {
  omitted: string[]
  stale: boolean
  disabled: boolean
  change: (ids: string[]) => void
}
type Props = { task: Task; deps: string[]; picker?: ReportPicker }

// Each omitted ID is scoped to this assignment, recipient and source attempt.
// Invalidating an omission must never silently turn it back into an inclusion.
export function reportPicker(
  p: Project,
  task: Task,
  attempt: string | undefined,
  to: Worker | undefined,
  selection: ReportSelection | undefined,
  disabled: boolean,
  update: (next?: ReportSelection) => void,
): ReportPicker | undefined {
  if (!selection && (!attempt || !to || !task.deps?.length)) return
  const scope = JSON.stringify([
    p.id,
    task.id,
    task.assignmentVersion,
    attempt,
    to?.id,
    to?.missionVersion,
    task.deps,
  ])
  const omitted = selection?.omitted ?? []
  const rows = selection && sources(p, { task, deps: task.deps ?? [] })
  const stale =
    !!selection &&
    (selection.scope !== scope ||
      !rows ||
      omitted.some((id) => !rows.some(({ dep }) => dep.id === id && dep.status === 'completed')))
  return {
    omitted,
    stale,
    disabled: disabled || !!p.activityStale || !!p.storageHold,
    change(ids) {
      update(ids.length ? { scope, omitted: task.deps.filter((id) => ids.includes(id)) } : undefined)
    },
  }
}

// A missing row can change every excerpt's byte allocation. Don't silently
// drop a source or renumber reports when the snapshot is ambiguous.
function sources(p: Project, { task, deps }: Props) {
  if (new Set(deps).size !== deps.length || unique(p.tasks, task.id) !== task) return
  const rows: { dep: Task; owner: Worker }[] = []
  for (const id of deps) {
    const dep = unique(p.tasks, id)
    if (!dep || dep === task || typeof dep.title !== 'string') return
    const owner = unique(p.workers, dep.worker)
    if (!owner) return
    rows.push({ dep, owner })
  }
  return rows
}

function Reports(props: Props) {
  const { p, open } = usePanel()
  if (p.activityStale || p.storageHold)
    return <p className="rd-warn">Current prerequisite results unverified. Wait for a fresh snapshot.</p>
  const rows = sources(p, props)
  if (!rows)
    return (
      <p className="rd-warn">A prerequisite or its agent is missing or ambiguous. Preview unavailable.</p>
    )
  const picker = props.picker
  if (picker?.stale) return <p className="rd-warn">Review result sharing before continuing.</p>
  const omitted = picker?.omitted ?? []
  let reports
  try {
    // Returned rows are dense. Match by the original R position, not array index.
    reports = new Map(
      prerequisiteReports(
        rows.map(({ dep }) => dep),
        omitted,
        p.workers,
      ).map((r) => [r.id, r]),
    )
  } catch {
    return <p className="rd-warn">The prerequisite excerpts could not be prepared.</p>
  }
  return (
    <>
      <p className="rd-muted">
        {picker
          ? 'Choose excerpts for the new agent’s first attempt only. Later attempts include all results. Source details remain visible. This leaves any copies in chat or other references intact. Prerequisites and code checks stay required. '
          : ''}
        Relay sends the latest included excerpts as references when work starts. They don’t verify code.
        Opening a source leaves this review.
      </p>
      {rows.map(({ dep, owner }, index) => {
        const id = reportId(index)
        const skip = omitted.includes(dep.id)
        const report = skip ? undefined : reports.get(id)
        const attempt = sourceAttempt(dep)
        const final =
          dep.status === 'completed' || (dep.status === 'cancelled' && dep.parent === props.task.id)
        return (
          <article key={dep.id}>
            <strong>
              {id} ·{' '}
              {skip
                ? 'Omitted on first attempt'
                : !report
                  ? 'Preview unavailable'
                  : final
                    ? report.source === 'result'
                      ? 'Accepted result'
                      : 'Title only'
                    : 'No accepted result'}
              {final && report?.truncated && ' · Showing end only'}
              {picker && props.task.codeDeps?.includes(dep.id) && ' · Code required'}
            </strong>
            {picker && dep.status === 'completed' && (
              <label className="rd-check">
                <input
                  type="checkbox"
                  checked={!skip}
                  disabled={picker.disabled}
                  aria-label={'Include ' + id + ' excerpt · ' + dep.id}
                  onChange={() =>
                    picker.change(skip ? omitted.filter((key) => key !== dep.id) : [...omitted, dep.id])
                  }
                />
                Include excerpt
              </label>
            )}
            <button type="button" className="rd-link" onClick={() => open({ kind: 'task', id: dep.id })}>
              Open source task · <bdi>{dep.title}</bdi> (<bdi>{dep.id}</bdi>)
            </button>
            <p className="rd-muted">
              <bdi>{owner.name}</bdi> (<bdi>{owner.id}</bdi>) · {dep.status}
              <br />
              Assigned checkout · <bdi>{owner.cwd || p.cwd}</bdi> ·{' '}
              <bdi>{(owner.cwd ? owner.branch : p.branch) || 'Branch unknown'}</bdi>
              {attempt && (
                <>
                  <br />
                  Last attempt · <bdi>{attempt.id}</bdi> · {attempt.status}
                </>
              )}
            </p>
            {final && report && (
              <p dir="auto" className="rd-move-excerpt">
                {report.text}
              </p>
            )}
          </article>
        )
      })}
    </>
  )
}

export function MoveReports(props: Props) {
  const [expanded, setExpanded] = useState(false)
  return (
    <details className="rd-move-reports" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>
        Preview prerequisite results ({props.deps.length})
        {props.picker &&
          !props.picker.stale &&
          (props.picker.omitted.length
            ? ' · ' + props.picker.omitted.length + ' omitted'
            : ' · All included')}
      </summary>
      {expanded && (
        <div role="region" aria-label="Prerequisite results" aria-live="off" tabIndex={0}>
          <Reports {...props} />
        </div>
      )}
    </details>
  )
}
