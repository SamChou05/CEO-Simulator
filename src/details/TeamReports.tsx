import { useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { live } from '../model'
import { displayId, uniqueById } from '../records'
import type { Task } from '../types'
import { usePanel } from './context'
import { Child } from './LeadProgress'
import { leadReports } from './leadReports'
import { TaskRow } from './TaskRows'

export function delegatedGoals(tasks: Task[], worker: string) {
  const parents = new Set(tasks.map((task) => task.parent).filter(Boolean))
  if (!parents.size) return []
  return uniqueById(tasks)
    .filter((task) => task.worker === worker && parents.has(task.id))
    .sort((a, b) => Number(live(b)) - Number(live(a)) || b.at - a.at)
}

export function TeamReports({ goals, current }: { goals: Task[]; current?: Task }) {
  const { open } = usePanel()
  // Keep the selected assignment stable through reordering and completion.
  const [id, select] = useState(() => goals.find((goal) => goal === current)?.id ?? goals[0]?.id)
  const goal = goals.find((task) => task.id === id)
  const short = displayId(goals.map((task) => task.id))
  return (
    <section className="rd-stack rd-team-reports" aria-label="Team reports">
      {goals.length === 1 && goal ? (
        <TaskRow task={goal} />
      ) : (
        <div className="rd-inline rd-tight">
          <select
            aria-label="Lead assignment"
            value={goal?.id ?? ''}
            onChange={(e) => select(e.target.value)}
          >
            {!goal && (
              <option value="" disabled>
                Choose an assignment
              </option>
            )}
            {goals.map((task) => (
              <option key={task.id} value={task.id}>
                {task.title} · {task.status} · {short(task.id)}
              </option>
            ))}
          </select>
          {goal && (
            <button
              type="button"
              className="rd-icon"
              title="Open lead assignment"
              aria-label="Open lead assignment"
              onClick={() => open({ kind: 'task', id: goal.id })}
            >
              <ChevronRight size={16} />
            </button>
          )}
        </div>
      )}
      {goal ? (
        <Reports key={goal.id} goal={goal} />
      ) : (
        <p className="rd-muted" role="status">
          This assignment is no longer available.
        </p>
      )}
    </section>
  )
}

function Reports({ goal }: { goal: Task }) {
  const { p } = usePanel()
  const { rows, phase, completed, held } = useMemo(() => leadReports(p, goal), [p, goal])
  const [filter, choose] = useState('All')
  const [query, search] = useState('')
  const term = query.trim().toLowerCase()
  const visible = rows.filter((row) => {
    if (filter === 'Needs you' && !row.attention) return false
    if (filter === 'Done' && row.task.status !== 'completed') return false
    return (
      !term ||
      [row.owner, row.task.title, row.task.files, row.outcome, ...row.links.map((link) => link.hint)].some(
        (value) => value?.toLowerCase().includes(term),
      )
    )
  })
  return (
    <>
      {phase && <span className="rd-muted">{phase}</span>}
      <div className="rd-inline rd-wrap rd-tight" role="group" aria-label="Filter delegated work">
        {(
          [
            ['All', rows.length],
            ['Needs you', held],
            ['Done', completed],
          ] as const
        ).map(([name, count]) => (
          <button
            key={name}
            type="button"
            className="rd-btn rd-mini"
            aria-pressed={filter === name}
            onClick={() => choose(name)}
          >
            {name} · {count}
          </button>
        ))}
      </div>
      <input
        type="search"
        aria-label="Search team reports"
        placeholder="Agent, task, file or report…"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      {!visible.length && (
        <span className="rd-muted" role="status">
          {rows.length ? 'No matching subtasks.' : 'Subtask links are unavailable.'}
        </span>
      )}
      {visible.map((row) => (
        <Child
          key={JSON.stringify([row.task.id, row.task.worker, row.task.assignmentVersion])}
          row={row}
          fullReport
        />
      ))}
    </>
  )
}
