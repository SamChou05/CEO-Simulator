import type { Task } from '../types'

export function hasDelegatedReview(tasks: Task[], task?: Task) {
  return (
    !!task?.checkAfterDelegation &&
    tasks.some((child) => child.parent === task.id && task.deps.includes(child.id))
  )
}

// Propagate a cancelled, missing or circular prerequisite to all the tasks
// downstream of it, including a lead that will wait for its delegated work.
export function prerequisiteChoices(tasks: Task[], selected: string[], self?: string, parent?: string) {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const unavailable = new Map<string, string>()
  const downstream = new Map<string, string[]>()
  function link(from: string, to: string) {
    if (!byId.has(from)) unavailable.set(from, 'This task is missing.')
    if (!downstream.has(from)) downstream.set(from, [])
    downstream.get(from)!.push(to)
  }
  for (const t of tasks) {
    if (t.id === self || t.id === parent) unavailable.set(t.id, 'This would create a circular dependency.')
    if (t.status === 'cancelled') unavailable.set(t.id, 'This task was cancelled.')
    for (const dep of t.deps) {
      const child = byId.get(dep)
      // A lead can still review the remaining work after a child is cancelled.
      if (child?.status === 'cancelled' && child.parent === t.id) continue
      link(dep, t.id)
    }
    if (t.parent && t.status !== 'completed' && t.status !== 'cancelled') link(t.id, t.parent)
  }
  // Map iteration visits entries added during the traversal exactly once.
  for (const id of unavailable.keys()) {
    for (const next of downstream.get(id) || []) {
      if (!unavailable.has(next))
        unavailable.set(next, 'Its dependency on “' + (byId.get(id)?.title || id) + '” is unavailable.')
    }
  }
  // A lead must review every child already linked to this assignment.
  // Cancellation is a report to that lead, never a result for another task.
  if (self) {
    for (const key of byId.get(self)?.deps || []) {
      if (byId.get(key)?.parent === self) unavailable.delete(key)
    }
  }
  return {
    dependencies: tasks.filter((t) => !unavailable.has(t.id)),
    unavailable: selected
      .filter((id) => unavailable.has(id) || !byId.has(id))
      .map((id) => ({
        id,
        title: byId.get(id)?.title || id,
        reason: unavailable.get(id) || 'This task is missing.',
      })),
  }
}
