import { useState } from 'react'
import { canOmitPendingResult } from '../../server/move-note.mjs'
import { prerequisitePreview, reportId, sourceAttempt } from '../../server/prerequisite-reports.mjs'
import { unique } from '../records'
import type { Project, Task, Worker } from '../types'
import { usePanel } from './context'
import './move-contents.css'

export type ReportSelection = { scope: string; omitted: string[]; pending: string[] }
export type ReportPicker = {
  omitted: string[]
  fields: { omitResults?: string[]; omitPendingResults?: string[] }
  stale: boolean
  disabled: boolean
  change: (ids: string[]) => void
}
type Props = { task: Task; deps: string[]; picker?: ReportPicker; readOnlyOmitted?: string[] }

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
  // An unfinished source may finish during review. Use the completed field
  // as soon as it does, but never widen a completed choice to a future result.
  const completed: string[] = []
  const pending: string[] = []
  if (selection?.scope === scope) {
    const rows = sources(p, { task, deps: task.deps ?? [] })
    for (const { dep } of rows ?? []) {
      if (!omitted.includes(dep.id)) continue
      if (dep.status === 'completed') completed.push(dep.id)
      else if (selection.pending.includes(dep.id) && canOmitPendingResult(task, dep)) pending.push(dep.id)
    }
  }
  const stale = completed.length + pending.length !== omitted.length
  return {
    omitted,
    fields: {
      ...(completed.length && { omitResults: completed }),
      ...(pending.length && { omitPendingResults: pending }),
    },
    stale,
    disabled: disabled || !!p.activityStale || !!p.storageHold,
    change(ids) {
      if (!ids.length) return update()
      const next = task.deps.filter((id) => ids.includes(id))
      const unfinished = next.filter((id) => unique(p.tasks, id)?.status !== 'completed')
      update({ scope, omitted: next, pending: unfinished })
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

// Both versions end at the same character. Show the exact prefix that
// would be added or left out so a long report needs no manual comparison.
function Excerpt({ text, alternate }: { text: string; alternate?: string }) {
  if (!alternate)
    return (
      <p dir="auto" className="rd-move-excerpt">
        {text}
      </p>
    )
  const more = alternate.length > text.length
  const end = more ? text : alternate
  const longer = more ? alternate : text
  const marked = (
    <>
      <mark>{longer.slice(0, longer.length - end.length)}</mark>
      {end}
    </>
  )
  return (
    <>
      <details className="rd-other-size">
        <summary>{more ? 'If more space is available' : 'If less space is available'}</summary>
        <p className="rd-muted">
          {more
            ? 'This would add the highlighted beginning.'
            : 'This would leave out the highlighted beginning of the current preview.'}
        </p>
        <p dir="auto" className="rd-alternate-excerpt">
          {more ? marked : end}
        </p>
      </details>
      <span className="rd-muted">Current preview</span>
      <p dir="auto" className="rd-move-excerpt">
        {more ? text : marked}
      </p>
    </>
  )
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
  const omitted = picker?.omitted ?? props.readOnlyOmitted ?? []
  const future = new Set(
    picker
      ? rows
          .filter(({ dep }) => dep.status !== 'completed' && canOmitPendingResult(props.task, dep))
          .map(({ dep }) => dep.id)
      : [],
  )
  let reports, alternatives
  try {
    // Returned rows are dense. Match by the original R position, not array index.
    const preview = prerequisitePreview(
      rows.map(({ dep }) => dep),
      omitted,
      p.workers,
    )
    reports = new Map(preview.reports.map((r) => [r.id, r]))
    alternatives = preview.alternatives
  } catch {
    return <p className="rd-warn">The prerequisite excerpts could not be prepared.</p>
  }
  const finalSource = (dep: Task) =>
    dep.status === 'completed' || (dep.status === 'cancelled' && dep.parent === props.task.id)
  const variable = rows.some(({ dep }, i) => finalSource(dep) && alternatives.has(reportId(i)))
  return (
    <>
      <p className="rd-muted">
        {picker
          ? 'Choose excerpts for the new agent’s first attempt only. Later attempts include all results. Source details remain visible. This leaves any copies in chat or other references intact. Prerequisites and code checks stay required. '
          : ''}
        Relay sends the latest included excerpts as references when work starts. They don’t verify code.
        Opening a source leaves this review.
      </p>
      {future.size > 0 && (
        <p className="rd-muted">
          This task still waits for unfinished prerequisites. Their results may arrive after review. Clear
          “Include future excerpt” to omit one from the first attempt only.
        </p>
      )}
      {variable && (
        <p className="rd-warn">
          Excerpts share a size limit. A pending result can change how much of another excerpt is sent. Expand
          the affected rows to compare.
        </p>
      )}
      {rows.map(({ dep, owner }, index) => {
        const id = reportId(index)
        const skip = omitted.includes(dep.id)
        const pending = future.has(dep.id)
        const report = skip ? undefined : reports.get(id)
        const alternate = alternatives.get(id)
        const attempt = sourceAttempt(dep)
        const final = finalSource(dep)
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
              {(picker || props.readOnlyOmitted) &&
                props.task.codeDeps?.includes(dep.id) &&
                ' · Code required'}
            </strong>
            {picker && (dep.status === 'completed' || pending) && (
              <label className="rd-check">
                <input
                  type="checkbox"
                  checked={!skip}
                  disabled={picker.disabled}
                  aria-label={(pending ? 'Include future ' : 'Include ') + id + ' excerpt · ' + dep.id}
                  onChange={() =>
                    picker.change(skip ? omitted.filter((key) => key !== dep.id) : [...omitted, dep.id])
                  }
                />
                {pending ? 'Include future excerpt' : 'Include excerpt'}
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
            {final && report && <Excerpt text={report.text} alternate={alternate} />}
          </article>
        )
      })}
    </>
  )
}

export function MoveReports(props: Props) {
  const [expanded, setExpanded] = useState(false)
  const excluded = props.readOnlyOmitted
  const count = excluded && props.deps.filter((id) => excluded.includes(id)).length
  return (
    <details className="rd-move-reports" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>
        Preview prerequisite results ({props.deps.length}){!!count && ' · ' + count + ' omitted'}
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
