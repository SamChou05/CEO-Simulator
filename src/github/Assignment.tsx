import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { statuses } from '../model'
import type { Project } from '../types'
import { linkedTasks, taskOwner, type GitHubDraftPanel } from './taskLinks'
import './assignment.css'

function ChangedAssignments({
  project,
  work,
  confirm,
}: {
  project: Project
  work: ReturnType<typeof linkedTasks>
  confirm: () => void
}) {
  const missions = [...work.activeMissions, ...work.staleMissions]
  const names = new Map(work.missions.map((run) => [run.id, run.name]))
  const tasks = [...work.unfinished, ...work.stages.values()]
  const overlaps = !!(tasks.length || missions.length)
  const notice = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    notice.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  return (
    <div className="rd-box rd-callout gh-assignment" ref={notice}>
      <div role="alert">
        <strong className="rd-inline">
          <TriangleAlert size={15} />{' '}
          {missions.length ? 'Review linked GitHub work' : 'Linked GitHub tasks changed'}
        </strong>
        {overlaps ? (
          <p>Review the unfinished work before assigning a separate task.</p>
        ) : (
          <p>No unfinished tasks are linked now. Confirm to continue.</p>
        )}
      </div>
      {overlaps && (
        <ul aria-label={missions.length ? 'Linked GitHub work' : 'Unfinished GitHub tasks'}>
          {missions.map((run) => (
            <li key={'mission:' + run.id}>
              <strong title={run.goal}>Mission · {names.get(run.id) ?? run.goal}</strong>
              <span>
                {run.unfinished} unfinished{run.unavailable ? ' · ' + run.unavailable + ' unavailable' : ''}
              </span>
            </li>
          ))}
          {tasks.map((task) => (
            <li key={'task:' + task.id}>
              <strong>{task.title}</strong>
              <span>
                {taskOwner(project.workers, task.worker)} · {statuses[task.status]}
                {work.taskRuns.has(task.id) && ' · ' + work.taskRuns.get(task.id)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="rd-btn rd-mini" onClick={confirm}>
        {overlaps ? 'Confirm separate task' : 'Confirm updated list'}
      </button>
    </div>
  )
}

export function useGitHubAssignment(project: Project, panel: GitHubDraftPanel, linked: boolean) {
  const ref = panel.kind === 'task' && !panel.id ? panel.github : undefined
  const current = useMemo(() => ref && linkedTasks(project, ref), [project, ref])
  const [confirmed, setConfirmed] = useState(() => {
    // The item summarizes mission progress. Require review of the actual
    // unfinished assignments here even on a freshly opened form.
    if (current?.activeMissions.length || current?.staleMissions.length) return undefined
    return panel.expectedGitHub ?? (current?.unfinished.length ? undefined : current?.scope)
  })
  // Never re-accept a superseded confirmation if the old set later returns.
  const scope = current?.scope
  useLayoutEffect(() => {
    if (confirmed !== undefined && confirmed !== scope) setConfirmed(undefined)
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
        work={current}
        confirm={() => setConfirmed(current.scope)}
      />
    ) : null,
  }
}
