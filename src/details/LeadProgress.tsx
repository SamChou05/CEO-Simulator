import { useId, useMemo, useState } from 'react'
import { ChevronRight, CircleAlert } from 'lucide-react'
import { live } from '../model'
import type { Task } from '../types'
import { usePanel } from './context'
import { leadReports } from './leadReports'
import './lead-progress.css'

type Row = ReturnType<typeof leadReports>['rows'][number]

function Child({ row }: { row: Row }) {
  const { open } = usePanel()
  const label = useId()
  const { task, owner, actions, outcome, links, panel } = row
  const origin =
    task.delegatedByLead === true
      ? 'Automatic'
      : task.delegatedByLead === false
        ? 'Manual'
        : 'Origin unrecorded'
  return (
    <div className="rd-lead-child">
      <button type="button" className="rd-row" onClick={() => open(panel)}>
        <span className="rd-fill rd-stack">
          <span className="rd-inline rd-wrap">
            <strong className="rd-fill" id={label} title={task.title}>
              {task.title}
            </strong>
            <span className="rd-pill" data-status={task.status}>
              {task.status}
            </span>
          </span>
          <span className="rd-muted">
            <bdi>{owner}</bdi> · {origin}
            {task.review && live(task) && ' · Review required'}
          </span>
          <span className="rd-muted rd-ellipsis" title={task.files}>
            {task.files ? 'Files · ' + task.files : 'No file scope'}
          </span>
          {outcome && (
            <span className="rd-lead-outcome">
              {outcome.length > 240 ? outcome.slice(0, 240).replace(/[\uD800-\uDBFF]$/, '') + '…' : outcome}
            </span>
          )}
          {!!actions.length && <span className="rd-name">{actions.join(' · ')}</span>}
        </span>
        <ChevronRight size={14} />
      </button>
      {links.map(({ label: action, panel, hint }) => (
        <button
          type="button"
          className="rd-link"
          key={JSON.stringify(panel)}
          aria-describedby={label}
          onClick={() => open(panel)}
        >
          <CircleAlert size={14} />
          <span>
            {action}
            {hint && <span className="rd-muted rd-ellipsis">{hint}</span>}
          </span>
          <ChevronRight size={14} />
        </button>
      ))}
    </div>
  )
}

export function LeadProgress({ task }: { task: Task }) {
  const { p } = usePanel()
  const [expanded, setExpanded] = useState(false)
  const { rows, completed, cancelled, held, phase } = useMemo(() => leadReports(p, task), [p, task])
  if (!rows.length) return <span className="rd-warn">Subtask links are unavailable.</span>
  if (rows.length === 1)
    return (
      <>
        {phase && <span className="rd-muted">{phase}</span>}
        <Child row={rows[0]} />
      </>
    )
  return (
    <details
      open={expanded}
      className="rd-deps rd-lead-progress"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        <span className="rd-fill">
          <span className="rd-name">
            {rows.length} subtasks · {completed} complete{cancelled > 0 && ' · ' + cancelled + ' cancelled'}
          </span>
          <span className="rd-inline rd-wrap rd-muted">
            {phase && <span>{phase}</span>}
            {held > 0 && (
              <span className="rd-warn">{held === 1 ? '1 needs attention' : held + ' need attention'}</span>
            )}
          </span>
        </span>
        <ChevronRight size={15} />
      </summary>
      {expanded && rows.map((row) => <Child key={row.task.id} row={row} />)}
    </details>
  )
}
