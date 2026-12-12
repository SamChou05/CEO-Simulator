import { gateAction, workGate } from '../attention/workGate.mjs'
import { live } from '../model'
import type { MissionScope } from '../missions/scope'
import type { Project, Task } from '../types'
import { connectionOrder, type Link, type TaskEdge } from './connections'

export type WaitSource = { project: Project; scope?: MissionScope; hidden?: readonly string[] }

type Step = {
  task: Task
  name: string
  parent?: number
  relation?: TaskEdge['relation']
  depth: number
  review?: ReturnType<typeof gateAction>
  repeated?: boolean
}

function index<T extends { id: string }>(items: T[]) {
  const result = new Map<string, T | undefined>()
  for (const item of items) {
    if (typeof item.id === 'string' && item.id.trim())
      result.set(item.id, result.has(item.id) ? undefined : item)
  }
  return result
}

// Follow exact task IDs from visible routes, never the next assignment on
// the same desk. A shared downstream blocker may occur on multiple branches.
export function waitChain({ project: p, scope, hidden }: WaitSource, agent: string, links: Link[]) {
  const tasks = index(p.tasks)
  const workers = index(p.workers)
  const issues = index(p.issues)
  const messages = index(p.messages)
  const requests = p.issues.filter((i) => !i.closed && issues.get(i.id) === i)
  const questions = p.messages.filter((m) => m.kind === 'question' && messages.get(m.id) === m)
  const edges = new Map<Task, Map<Task, TaskEdge>>()
  const roots = new Set<Task>()
  for (const wait of links
    .filter((l) => l.waits?.length)
    .sort(connectionOrder)
    .flatMap((l) => l.waits ?? [])) {
    const { from, to } = wait
    if (!live(from) || !live(to)) continue
    if (from.worker === agent) roots.add(from)
    if (!edges.has(from)) edges.set(from, new Map())
    edges.get(from)!.set(to, wait)
  }

  const rows: Step[] = []
  const path = new Set<Task>()
  const seen = new Set<Task>()
  let cycle = false
  let ambiguous = false
  let limited = false
  function visit(task: Task, parent?: number, relation?: TaskEdge['relation']) {
    if (rows.length >= 32 || path.size >= 8) {
      limited = true
      return
    }
    const owner = workers.get(task.worker)
    if (tasks.get(task.id) !== task || !owner || owner.archived) {
      ambiguous = true
      return
    }
    if (path.has(task)) {
      cycle = true
      return
    }
    // Only a request for this exact assignment belongs on its row. Walking
    // the entire project here would surface gates beyond the visible layers.
    const gate = workGate({ ...p, tasks: [task], issues: requests, messages: questions }, task)
    const repeated = seen.has(task)
    const n = rows.push({
      task,
      name: owner.name,
      depth: path.size,
      parent,
      relation,
      repeated,
      review: gate && !repeated ? gateAction(p, gate) : undefined,
    })
    if (repeated) return
    seen.add(task)
    path.add(task)
    for (const edge of edges.get(task)?.values() ?? []) {
      // Shared file ownership is transient. Do not report a circular
      // prerequisite when the lead and the delegate point at each other.
      if (
        parent &&
        rows[parent - 1].task === edge.to &&
        (relation === 'Shared files' || edge.relation === 'Shared files')
      )
        continue
      visit(edge.to, n, edge.relation)
      if (limited && rows.length >= 32) break
    }
    // No line runs from a desk to itself. Still follow a verified local
    // prerequisite of a task already reached, respecting the same filters.
    if (!hidden?.includes('dependency') && (!scope || scope.tasks.has(task.id))) {
      for (const id of new Set(task.deps)) {
        if (limited && rows.length >= 32) break
        const pre = tasks.get(id)
        if (!pre || pre.worker !== task.worker || !live(pre) || pre.parent === task.id) continue
        visit(pre, n, scope?.prerequisites.has(id) ? 'External prerequisite' : 'Prerequisite')
      }
    }
    path.delete(task)
  }
  for (const root of roots) {
    if (!seen.has(root)) visit(root)
    if (limited && rows.length >= 32) break
  }
  return { rows, count: seen.size, cycle, ambiguous, limited }
}
