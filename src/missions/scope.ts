import type { Message, Worker, Task } from '../types'
import type { Mission, MissionProject } from './plan'

export type MissionScope = {
  mission: Mission
  tasks: Set<string>
  messages: Set<string>
  owners: Set<string>
  participants: Set<string>
  prerequisites: Set<string>
}

// presentProject retains these on the wire, including replies whose sender
// was working on an unrelated assignment.
type Delivery = Message & { usageRoot?: string; resume?: string }

const validId = (id: unknown): id is string => typeof id === 'string' && !!id.trim()

// A duplicate ID cannot identify a unique record in a damaged snapshot.
function indexById<T extends { id: string }>(rows: T[]) {
  const index = new Map<string, T | undefined>()
  if (!Array.isArray(rows)) return index
  for (const row of rows) {
    if (validId(row?.id)) index.set(row.id, index.has(row.id) ? undefined : row)
  }
  return index
}

export function messageTaskIds(rows: Delivery[]): Map<string, string> {
  const index = indexById(rows)
  const resolved = new Map<Delivery, string>()
  const linked = (id?: string) => (validId(id) ? id : '')

  // Match server/usage/budget.mjs. A captured standalone message root is
  // definitive too. Only legacy replies need to walk back to their question.
  function origin(m: Delivery): string | Delivery {
    const root = m.usageRoot
    if (root) return typeof root === 'string' && root.startsWith('task:') ? linked(root.slice(5)) : ''
    if (m.resume) return linked(m.resume)
    if (m.replyTo && index.has(m.replyTo)) return index.get(m.replyTo) ?? ''
    return linked(m.task)
  }

  // Snapshots are newest first. Memoize each chain, without using the call
  // stack even if a long legacy exchange is presented in reverse order.
  function resolve(start: Delivery) {
    let next = resolved.get(start) ?? origin(start)
    if (typeof next === 'string') return next
    const path = new Set([start])
    let last = start
    while (typeof next !== 'string' && !path.has(next)) {
      path.add(next)
      last = next
      next = resolved.get(next) ?? origin(next)
    }
    // On a corrupt loop, usage falls back to the task immediately before
    // revisiting a message. Each entry into the loop has its own predecessor.
    let match = typeof next === 'string' ? next : linked(last.task)
    let inCycle = false
    for (const m of path) {
      resolved.set(m, match)
      if (m === next) inCycle = true
      if (inCycle) match = linked(m.task)
    }
    return resolved.get(start)
  }

  const taskIds = new Map<string, string>()
  for (const message of index.values()) {
    if (!message) continue
    const task = resolve(message)
    if (task) taskIds.set(message.id, task)
  }
  return taskIds
}

function scopedMessages(rows: Delivery[], tasks: Set<string>, participants: Set<string>) {
  const assignments = messageTaskIds(rows)
  const messages = new Set<string>()
  for (const m of Array.isArray(rows) ? rows : []) {
    const task = assignments.get(m?.id)
    if (!task || !tasks.has(task)) continue
    messages.add(m.id)
    if (validId(m.from)) participants.add(m.from)
    if (validId(m.to)) participants.add(m.to)
  }
  return messages
}

// Step IDs are local to a workflow. Attribute work by the recorded task ID,
// retaining missing historical stages for messages but rejecting duplicate
// task records and claims shared across runs.
export function taskMissions(p: MissionProject, index = indexById(p.tasks)) {
  const runs = new Map<string, Mission>()
  if (!p.missions?.length) return runs
  const children = new Map<string, string[]>()
  for (const task of index.values()) {
    if (!validId(task?.parent)) continue
    const siblings = children.get(task.parent)
    if (siblings) siblings.push(task.id)
    else children.set(task.parent, [task.id])
  }
  const conflicts = new Set<string>()
  function claim(id: string, mission: Mission) {
    if (!validId(id) || (index.has(id) && !index.get(id))) return
    const previous = runs.get(id)
    if (previous && previous !== mission) conflicts.add(id)
    else runs.set(id, mission)
  }
  for (const mission of indexById(p.missions).values()) {
    if (!mission || !Array.isArray(mission.steps)) continue
    for (const step of mission.steps) claim(step?.task, mission)
  }
  // A delegate may be directly claimed before we visit its parent. Propagate
  // conflicts separately so the whole branch is independent of record order.
  for (const [id, mission] of runs) {
    for (const child of children.get(id) ?? []) claim(child, mission)
  }
  for (const id of conflicts) {
    runs.delete(id)
    for (const child of children.get(id) ?? []) conflicts.add(child)
  }
  return runs
}

/** Select one recorded mission in this project. Membership never follows worker identity. */
export function missionScope(p: MissionProject, id?: string): MissionScope | undefined {
  if (!validId(id) || !Array.isArray(p.missions)) return
  const matches = p.missions.filter((m) => m?.id === id)
  if (matches.length !== 1) return
  const [mission] = matches
  const index = indexById(p.tasks)
  const tasks = new Set<string>()
  for (const [task, owner] of taskMissions(p, index)) if (owner === mission) tasks.add(task)
  if (!tasks.size) return

  // Leads can depend on their own delegates. Classify dependencies only
  // after the full delegation tree is known, and stop at its boundary.
  const owners = new Set<string>()
  const prerequisites = new Set<string>()
  for (const taskId of tasks) {
    const task = index.get(taskId)
    if (validId(task?.worker)) owners.add(task.worker)
    if (Array.isArray(task?.deps)) {
      for (const dep of task.deps) if (validId(dep) && !tasks.has(dep)) prerequisites.add(dep)
    }
  }
  const participants = new Set(owners)
  for (const dep of prerequisites) {
    const worker = index.get(dep)?.worker
    if (validId(worker)) participants.add(worker)
  }
  const messages = scopedMessages(p.messages, tasks, participants)
  return { mission, tasks, messages, owners, participants, prerequisites }
}

// A participant may own a waiting stage while running a different task.
// Only a dedicated delivery turn can describe the current work by message.
export function missionWork(scope: MissionScope, worker: Worker, task?: Task) {
  if (task) {
    if (scope.tasks.has(task.id)) return 'task'
    if (scope.prerequisites.has(task.id)) return 'input'
    return 'other'
  }
  const run = worker.run
  if (!run) return 'idle'
  if (
    !run.task &&
    ((run.delivery && scope.messages.has(run.delivery)) ||
      run.deliveries?.some((id) => scope.messages.has(id)))
  )
    return 'message'
  return 'other'
}
