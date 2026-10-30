import { useMemo } from 'react'
import type { Task } from '../types'
import { assignmentLabels } from '../work/assignmentLabels'
import { usePanel } from './context'

// Qualify an already verified task link. Either agent may now be on a different run.
export function AssignmentIdentity({ task }: { task: Task }) {
  const { p } = usePanel()
  const { mission, tag } = useMemo(() => assignmentLabels(p)(task.id), [p, task.id]) ?? {}
  if (!mission && !tag) return null
  return (
    <span className="rd-muted">
      {p.activityStale && 'Last known · '}
      {mission && (
        <>
          Mission · <bdi>{mission}</bdi>
        </>
      )}
      {mission && tag && ' · '}
      {tag && <bdi>Task #{tag}</bdi>}
    </span>
  )
}
