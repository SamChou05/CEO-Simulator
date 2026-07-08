import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { statuses } from '../model'
import type { Project, Task } from '../types'
import { linkedTasks, type GitHubDraftPanel } from './taskLinks'
import './assignment.css'

function ChangedAssignments({
  project,
  tasks,
  confirm,
}: {
  project: Project
  tasks: Task[]
  confirm: () => void
}) {
  const notice = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    notice.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  return (
    <div className="rd-box rd-callout gh-assignment" ref={notice}>
      <div role="alert">
        <strong className="rd-inline">
          <TriangleAlert size={15} /> Linked GitHub tasks changed
        </strong>
        {tasks.length ? (
          <p>Review the unfinished work before assigning a separate task.</p>
        ) : (
          <p>No unfinished tasks are linked now. Confirm to continue.</p>
        )}
      </div>
      {!!tasks.length && (
        <ul aria-label="Unfinished GitHub tasks">
          {tasks.map((task) => {
            const owner = project.workers.find((w) => w.id === task.worker)
            const name = owner ? owner.name + (owner.archived ? ' (archived)' : '') : 'Owner unavailable'
            return (
              <li key={task.id}>
                <strong>{task.title}</strong>
                <span>
                  {name} · {statuses[task.status]}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      <button type="button" className="rd-btn rd-mini" onClick={confirm}>
        {tasks.length ? 'Confirm separate task' : 'Confirm updated list'}
      </button>
    </div>
  )
}

export function useGitHubAssignment(project: Project, panel: GitHubDraftPanel, linked: boolean) {
  const ref = panel.kind === 'task' && !panel.id ? panel.github : undefined
  const current = useMemo(() => ref && linkedTasks(project, ref), [project, ref])
  const [confirmed, setConfirmed] = useState(
    () => panel.expectedGitHub ?? (current?.unfinished.length ? undefined : current?.scope),
  )
  // Never re-accept a superseded confirmation if the old set later returns.
  const scope = current?.scope
  useLayoutEffect(() => {
    if (confirmed !== scope) setConfirmed(undefined)
  }, [confirmed, scope])

  if (!linked || !current) return { blocked: false, fields: {}, notice: null }
  const blocked = confirmed !== current.scope
  return {
    blocked,
    fields: { expectedGitHub: confirmed ?? null },
    notice: blocked ? (
      <ChangedAssignments
        key={current.scope}
        project={project}
        tasks={current.unfinished}
        confirm={() => setConfirmed(current.scope)}
      />
    ) : null,
  }
}
