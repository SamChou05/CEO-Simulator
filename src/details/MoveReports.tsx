import { useState } from 'react'
import { prerequisiteReports, sourceAttempt } from '../../server/prerequisite-reports.mjs'
import { unique } from '../records'
import type { Project, Task, Worker } from '../types'
import { usePanel } from './context'
import './move-contents.css'

type Props = { task: Task; deps: string[] }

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
  let reports
  try {
    reports = prerequisiteReports(rows.map(({ dep }) => dep))
  } catch {
    return <p className="rd-warn">The prerequisite excerpts could not be prepared.</p>
  }
  return (
    <>
      <p className="rd-muted">
        Relay sends the latest excerpts automatically as references when work starts. They don’t verify code.
        Opening a source leaves this review.
      </p>
      {rows.map(({ dep, owner }, index) => {
        const report = reports[index]
        const attempt = sourceAttempt(dep)
        const final =
          dep.status === 'completed' || (dep.status === 'cancelled' && dep.parent === props.task.id)
        return (
          <article key={dep.id}>
            <strong>
              {report.id} ·{' '}
              {final ? (report.source === 'result' ? 'Accepted result' : 'Title only') : 'No accepted result'}
              {final && report.truncated && ' · Showing end only'}
            </strong>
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
            {final && (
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
      <summary>Preview prerequisite results ({props.deps.length})</summary>
      {expanded && (
        <div role="region" aria-label="Prerequisite results" aria-live="off" tabIndex={0}>
          <Reports {...props} />
        </div>
      )}
    </details>
  )
}
