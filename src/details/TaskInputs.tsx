import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { identifier } from '../../server/attempt-evidence.mjs'
import { unique } from '../records'
import type { Task } from '../types'
import { usePanel } from './context'
import { SharedContext, taskBrief } from './MoveBrief'
import { TaskDeferred } from './MoveDeferred'
import { MoveReports } from './MoveReports'

// Compute only while inspecting, from the current project snapshot. Unlike a
// reassignment review this never sets a guard or changes the saved selection.
function CurrentInputs({ task }: { task: Task }) {
  const { p } = usePanel()
  const owner = unique(p.workers, task.worker)
  const receipt = taskBrief(p, task, task.worker)
  const omitted = task.moveNote?.omitResults
  if (
    !owner ||
    owner.archived ||
    owner.threadAccountMismatch ||
    !receipt ||
    (task.moveNote && task.moveNote.worker !== task.worker) ||
    (omitted !== undefined && (!Array.isArray(omitted) || !omitted.every(identifier)))
  )
    return (
      <p role="status" className="rd-warn">
        Task inputs unavailable. Check the assignment and wait for a current snapshot.
      </p>
    )

  return (
    <>
      <p className="rd-muted">
        Current inputs for <bdi>{owner.name}</bdi> if this assignment starts next. They can change before
        dispatch. This preview covers shared guidance, prerequisite results and queued findings. The agent can
        still see its thread history.
      </p>
      {!!task.deps?.length && <MoveReports task={task} deps={task.deps} readOnlyOmitted={omitted ?? []} />}
      <TaskDeferred task={task} to={owner} />
      <div className="rd-move-brief">
        <section className="rd-stack rd-tight" tabIndex={0} aria-label="Shared project guidance">
          <SharedContext required={task.decisionRefs ?? []} receipt={receipt} />
        </section>
      </div>
    </>
  )
}

export function TaskInputs({ task }: { task: Task }) {
  const { p } = usePanel()
  const [expanded, setExpanded] = useState(false)
  if (p.demo || task.planOnly || !['queued', 'waiting', 'failed', 'interrupted'].includes(task.status))
    return null
  return (
    <details className="rd-deps" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>
        Preview task inputs <ChevronRight size={14} aria-hidden />
      </summary>
      {expanded && (
        <div className="rd-stack rd-tight" role="region" aria-label="Task inputs">
          <CurrentInputs task={task} />
        </div>
      )}
    </details>
  )
}
