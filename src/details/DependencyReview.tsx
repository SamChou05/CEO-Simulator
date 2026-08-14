import { useState } from 'react'
import type { Issue, Task } from '../types'
import { usePanel } from './context'
import { TaskRow } from './TaskRows'

export function DependencyReview({ issue, task }: { issue: Issue; task?: Task }) {
  const { p, run, busy, close } = usePanel()
  const [reviewed, setReviewed] = useState(false)
  const ids = issue.cancelledPrerequisites
  const byId = new Map(p.tasks.map((t) => [t.id, t]))
  const cancelled = (task?.deps || [])
    .map((id) => byId.get(id))
    .filter((dep): dep is Task => dep?.status === 'cancelled' && dep.parent !== task?.id)
  if (
    !task?.assignmentVersion ||
    task.worker !== issue.worker ||
    task.status !== 'waiting' ||
    !ids?.length ||
    ids.length !== cancelled.length ||
    cancelled.some((dep, index) => dep.id !== ids[index])
  )
    return <p role="alert">This review is out of date. Refresh Relay to see the current prerequisites.</p>

  const scope = {
    id: issue.id,
    expectedAssignmentVersion: task.assignmentVersion,
    cancelledPrerequisites: ids,
  }
  const code = new Set(task.codeDeps)
  return (
    <div className="rd-stack">
      <div className="rd-stack rd-tight">
        <span className="rd-name">Cancelled prerequisites ({ids.length})</span>
        {cancelled.map((dep) => (
          <TaskRow
            key={dep.id}
            task={dep}
            person
            dependency={code.has(dep.id) ? 'Require code' : 'Result only'}
          />
        ))}
      </div>
      <label className="rd-check">
        <input
          type="checkbox"
          checked={reviewed}
          disabled={busy}
          onChange={(event) => setReviewed(event.target.checked)}
        />
        <span>
          I reviewed {ids.length === 1 ? 'this cancellation' : `all ${ids.length} cancellations`}. The task
          may start without {ids.some((id) => code.has(id)) ? 'the required code' : 'the cancelled work'}.
        </span>
      </label>
      <div className="rd-inline rd-wrap">
        <button
          className="rd-btn"
          disabled={busy}
          onClick={() => run('resolve', { ...scope, answer: 'Cancel task' }, close)}
        >
          Cancel task
        </button>
        <button
          className="rd-primary"
          disabled={busy || !reviewed}
          onClick={() => run('resolve', { ...scope, answer: 'Skip cancelled prerequisites' }, close)}
        >
          Skip cancelled prerequisites
        </button>
      </div>
    </div>
  )
}
