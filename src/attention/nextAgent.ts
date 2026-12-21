import { uniqueById } from '../records'
import type { Project } from '../types'
import { attentionSignals, threadKey } from './signals.mjs'

// Cycle by agent, even when one agent has several requests. Reading a chat
// does not resolve a request, so the current thread is the cursor.
export function nextAgent(projects: Project[], current: Project, active?: string) {
  const scope = uniqueById(projects).filter(
    (p) => !p.activityStale && !p.storageHold && (current.demo ? p === current : !p.demo),
  )
  const { required } = attentionSignals(scope, Date.now())
  const choices = scope
    .flatMap((project) =>
      uniqueById(project.workers).flatMap((worker) => {
        const key = threadKey(project, worker.id)
        const reason = required.get(key)
        if (worker.archived || !reason) return []
        const priority = reason === 'Permission pending' ? 0 : reason === 'Decision pending' ? 1 : 2
        return [{ key, project, worker, priority }]
      }),
    )
    .sort((a, b) => a.priority - b.priority || a.key.localeCompare(b.key))
  const next = choices[choices.findIndex((item) => item.key === active) + 1] ?? choices[0]
  return next?.key === active ? undefined : next
}
