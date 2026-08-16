import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Avatar } from '../Avatar'
import { by } from '../model'
import type { Issue, Task } from '../types'
import { usePanel } from './context'
import './dependencyReview.css'

// Generated IDs are normally distinct at a glance. Imported IDs may
// share a prefix or suffix, so never shorten them into identical labels.
function displayId(ids: string[]) {
  const prefix = (id: string) => id.slice(0, 8)
  const suffix = (id: string) => id.slice(-8)
  if (new Set(ids.map(prefix)).size === ids.length) return prefix
  if (new Set(ids.map(suffix)).size === ids.length) return suffix
  return (id: string) => id
}

export function DependencyReview({ issue, task }: { issue: Issue; task?: Task }) {
  const { p, run, busy, close, open } = usePanel()
  const [reviewed, setReviewed] = useState(false)
  const [failed, setFailed] = useState(false)
  const ids = issue.cancelledPrerequisites
  const byId = new Map<string, Task | undefined>()
  for (const row of p.tasks) byId.set(row.id, byId.has(row.id) ? undefined : row)
  const cancelled = (task?.deps || [])
    .map((id) => byId.get(id))
    .filter((dep): dep is Task => dep?.status === 'cancelled' && dep.parent !== task?.id)
  if (
    !task?.assignmentVersion ||
    byId.get(task.id) !== task ||
    task.worker !== issue.worker ||
    task.status !== 'waiting' ||
    !ids?.length ||
    new Set(ids).size !== ids.length ||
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
  const identify = displayId(ids)
  async function resolve(answer: string) {
    if (!(await run('resolve', { ...scope, answer }, close))) {
      setReviewed(false)
      setFailed(true)
    }
  }
  return (
    <div className="rd-stack rd-cancellations">
      <div className="rd-stack rd-tight">
        <span className="rd-name">Cancelled prerequisites ({ids.length})</span>
        {cancelled.map((dep) => {
          const owner = by(p, dep.worker)
          return (
            <button
              type="button"
              className="rd-row"
              key={dep.id}
              onClick={() => open({ kind: 'task', id: dep.id })}
            >
              <Avatar skin={owner?.skin} size={23} />
              <span className="rd-fill">
                {dep.title}
                <span className="rd-muted rd-copy">
                  {owner?.name || dep.worker} ·{' '}
                  {code.has(dep.id) ? <strong>Require code</strong> : 'Result only'}
                </span>
                {ids.length > 1 && (
                  <span className="rd-muted" title={dep.id}>
                    #{identify(dep.id)}
                    {dep.files && ' · ' + (dep.files.length > 65 ? dep.files.slice(0, 64) + '…' : dep.files)}
                  </span>
                )}
              </span>
              <ChevronRight size={14} />
            </button>
          )
        })}
      </div>
      {failed && (
        <p role="status">
          The change wasn’t confirmed. Check the latest task and prerequisites before trying again.
        </p>
      )}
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
        <button className="rd-btn" disabled={busy} onClick={() => resolve('Cancel task')}>
          Cancel task
        </button>
        <button
          className="rd-primary"
          disabled={busy || !reviewed}
          onClick={() => resolve('Skip cancelled prerequisites')}
        >
          Skip cancelled prerequisites
        </button>
      </div>
    </div>
  )
}
