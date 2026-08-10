import { delegatedWait } from '../attention/delegatedWait.mjs'
import { impactedTasks } from '../attention/decisions.mjs'
import { workGate } from '../attention/workGate.mjs'
import { live } from '../model'
import type { Project, Task } from '../types'

type Step = {
  task: Task
  requiredBy: { task: Task; label: string }[]
  waitingFor: Set<string>
  inputs: number
}
type Gate = NonNullable<ReturnType<typeof workGate>>

// Opening by ID is unsafe if an older snapshot contains conflicting rows.
function unique<T extends { id: string }>(rows: T[]) {
  const byId = new Map<string, T>()
  const seen = new Set<string>()
  for (const row of rows) {
    if (seen.has(row.id)) byId.delete(row.id)
    else if (row.id) byId.set(row.id, row)
    seen.add(row.id)
  }
  return byId
}

export function taskPath(project: Project, root: Task, highlighted?: string) {
  if (!live(root)) return
  const tasks = unique(project.tasks)
  if (tasks.get(root.id) !== root) return
  const workers = unique(project.workers)
  const p = {
    ...project,
    tasks: [...tasks.values()],
    workers: [...workers.values()],
    issues: [...unique(project.issues).values()],
    messages: [...unique(project.messages).values()],
  }
  const delegates = new Map<string, string[]>()
  for (const t of p.tasks) {
    if (!t.parent || !live(t)) continue
    if (!delegates.has(t.parent)) delegates.set(t.parent, [])
    delegates.get(t.parent)!.push(t.id)
  }

  // Map insertion order gives breadth-first paths. A shared prerequisite
  // gets one row and keeps all its consumers even across different depths.
  const steps = new Map<string, Step>()
  const repairs = new Map<Task, string[]>()
  function visit(task: Task) {
    if (!steps.has(task.id)) steps.set(task.id, { task, requiredBy: [], waitingFor: new Set(), inputs: 0 })
    return steps.get(task.id)!
  }
  visit(root)
  for (const step of steps.values()) {
    const t = step.task
    const code = new Set(t.codeDeps)
    for (const id of new Set([...(t.deps ?? []), ...code, ...(delegates.get(t.id) ?? [])])) {
      const dep = tasks.get(id)
      if (dep?.status === 'completed' || (dep?.status === 'cancelled' && dep.parent === t.id)) continue
      if (!dep || dep.status === 'cancelled') {
        if (!repairs.has(t)) repairs.set(t, [])
        repairs
          .get(t)!
          .push(dep ? 'Cancelled prerequisite · ' + dep.title : 'Unavailable prerequisite · ' + id)
        continue
      }
      const label = code.has(id) ? 'Code for' : dep.parent === t.id ? 'Delegated by' : 'Result for'
      visit(dep).requiredBy.push({ task: t, label })
      step.waitingFor.add(dep.worker)
      step.inputs++
    }
  }

  // Remove leaves without recursion. A second route to the same assignment
  // is a normal branch merge, not evidence of a circular dependency.
  const complete = [...steps.values()].filter((s) => !s.inputs)
  for (const step of complete) {
    for (const link of step.requiredBy) {
      const parent = steps.get(link.task.id)!
      parent.inputs--
      if (!parent.inputs) complete.push(parent)
    }
  }
  const cyclic = complete.length !== steps.size
  const extra = (task: Task) =>
    !workers.has(task.worker) ||
    task.waitReason ||
    (task.delegatedWait && delegatedWait(p, task)) ||
    (['queued', 'waiting'].includes(task.status) && workers.get(task.worker)?.queuePaused)
  const upstream = [...steps.values()].slice(1).filter(({ task }) => task.parent !== root.id || extra(task))
  const downstream = impactedTasks(p, [root.id]).filter((t) => !steps.has(t.id) && t.id !== root.parent)
  const questions = p.messages.filter(
    (m) =>
      m.kind === 'question' &&
      !m.dismissed &&
      m.state !== 'acted' &&
      !!m.task &&
      !!m.from &&
      steps.get(m.task)?.task.worker === m.from,
  )
  for (const m of questions) steps.get(m.task!)!.waitingFor.add(m.to)
  const requests = new Map<string, Gate>()
  workGate(p, root, (g) => {
    // The task's primary action and direct delegation reviews stay visible.
    if (g.issue.id === highlighted || (g.issue.task && tasks.get(g.issue.task)?.parent === root.id)) return
    if (!g.direct && steps.has(g.task) && !requests.has(g.issue.id)) requests.set(g.issue.id, g)
  })

  // The parent, direct tasks, and one primary action already have dedicated
  // controls. Keep a simple assignment free of a second copy of that list.
  const more = upstream.some(
    ({ task, requiredBy }) => extra(task) || requiredBy.some((link) => link.task !== root),
  )
  if (!more && !cyclic && !repairs.size && !requests.size && !questions.length && !downstream.length) return
  return {
    p,
    upstream,
    downstream,
    workers,
    tasks,
    questions,
    repairs,
    requests: [...requests.values()],
    cyclic,
  }
}
