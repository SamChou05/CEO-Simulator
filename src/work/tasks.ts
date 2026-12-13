import { derivedIssuePanel, gateAction, workGate } from '../attention/workGate.mjs'
import { delegatedWait } from '../attention/delegatedWait.mjs'
import { label, live } from '../model'
import type { MissionScope } from '../missions/scope'
import { unique } from '../records'
import type { Issue, Project, Task } from '../types'

// A task can need review while the same agent processes a different
// assignment or a message. Link only to a current, unambiguous task.
export function otherTaskReview(p: Project, issues: Issue[], current?: Task, scope?: MissionScope) {
  if (p.activityStale) return
  for (const issue of issues) {
    const { task, kind } = issue
    if (issue.closed || !task || task === current?.id || (kind !== 'check' && kind !== 'decision change'))
      continue
    if (scope && !scope.tasks.has(task) && !scope.prerequisites.has(task)) continue
    const target = derivedIssuePanel(issue.id)
    if (target?.kind !== 'task' || target.id !== task) continue
    const held = unique(p.tasks, task)
    if (held && held.worker === issue.worker && (held.status === 'waiting' || held.status === 'queued'))
      return { issue, held }
  }
}

function groupBy<T>(rows: T[], key: (row: T) => string | undefined) {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const id = key(row)
    if (id === undefined) continue
    const group = groups.get(id)
    if (group) group.push(row)
    else groups.set(id, [row])
  }
  return groups
}

// Share lookups within one projection only. A new snapshot can change any
// assignment or gate without changing the task ID.
export function taskContext(p: Project) {
  const byId = new Map<string, Task>()
  for (const t of p.tasks) if (!byId.has(t.id)) byId.set(t.id, t)
  const children = groupBy(p.tasks, (t) => t.parent)
  const questions = groupBy(p.messages, (m) =>
    !m.dismissed && m.kind === 'question' && m.state !== 'acted' ? m.task : undefined,
  )
  const open = p.issues.some((i) => !i.closed)
  const gateFor = (t?: Task) => (open && t && live(t) ? workGate(p, t) : undefined)

  function waitingOn(t: Task, gate: ReturnType<typeof workGate>) {
    if (!live(t)) return ''
    const shared = !gate?.direct && delegatedWait(p, t)
    if (shared) return shared.text
    if (gate) {
      const { label, hint } = gateAction(p, gate)
      return gate.direct ? hint : label + ' · ' + hint
    }
    if (t.waitReason) return t.waitReason
    const reasons: string[] = []
    for (const key of t.deps) {
      const d = byId.get(key)
      if (!d || d.status === 'completed' || (d.status === 'cancelled' && d.parent === t.id)) continue
      reasons.push(label(p, d.worker) + ' · ' + d.title + (d.status === 'cancelled' ? ' (cancelled)' : ''))
    }
    for (const m of questions.get(t.id) ?? []) reasons.push(label(p, m.to) + ' · ' + m.text)
    return reasons.length ? 'Waiting for ' + reasons.join(', ') : ''
  }

  return { p, byId, children, gateFor, waitingOn }
}

export type TaskContext = ReturnType<typeof taskContext>

// Only roots are sorted. Keep their immediate children in snapshot order,
// then append deeper descendants and cycles in their original order.
export function orderedTasks({ p, byId, children }: TaskContext) {
  const { tasks } = p
  const roots = tasks.filter((t) => !t.parent || !byId.has(t.parent))
  roots.sort((a, b) => Number(live(b)) - Number(live(a)) || b.at - a.at)
  const ordered: Task[] = []
  for (const root of roots) {
    ordered.push(root)
    for (const child of children.get(root.id) ?? []) ordered.push(child)
  }
  const seen = new Set(ordered)
  for (const t of tasks) if (!seen.has(t)) ordered.push(t)
  return ordered
}

export function subtaskProgress(children?: Task[]) {
  if (!children?.length) return
  let complete = 0
  let total = 0
  for (const child of children) {
    if (child.status !== 'cancelled') total++
    if (child.status === 'completed') complete++
  }
  return complete + ' of ' + total + ' subtasks complete'
}
