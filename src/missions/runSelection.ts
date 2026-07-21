import type { Mission, MissionProject } from './plan'
import { messageTaskIds, taskMissions } from './scope'

export type RunRef = { project: string; mission: string }
type Matches = { tasks: Map<string, Mission>; messages: Map<string, Mission> }

const validId = (value: unknown) => typeof value === 'string' && !!value.trim()

// Only a cleared or absent filter means "all". Keep a damaged saved
// selection active even when none of its references can be resolved.
function groupRuns(refs?: RunRef[]) {
  if (refs === undefined || (Array.isArray(refs) && !refs.length)) return
  const groups = new Map<string, Set<string>>()
  if (!Array.isArray(refs)) return groups
  for (const ref of refs) {
    if (!validId(ref?.project) || !validId(ref?.mission)) continue
    const ids = groups.get(ref.project)
    if (ids) ids.add(ref.mission)
    else groups.set(ref.project, new Set([ref.mission]))
  }
  return groups
}

/** Compare saved intent independently of run availability or display order. */
export function sameRuns(a?: RunRef[], b?: RunRef[]): boolean {
  const left = groupRuns(a)
  const right = groupRuns(b)
  if (!left || !right) return left === right
  if (left.size !== right.size) return false
  for (const [project, ids] of left) {
    const other = right.get(project)
    if (other?.size !== ids.size) return false
    for (const id of ids) if (!other.has(id)) return false
  }
  return true
}

/** Resolve exact project-local memberships. An empty map means no matching work. */
export function runSelection(projects: MissionProject[], refs?: RunRef[]): Map<string, Matches> | undefined {
  const groups = groupRuns(refs)
  if (!groups) return
  const result = new Map<string, Matches>()
  if (!groups.size || !Array.isArray(projects)) return result
  const available = new Map<string, MissionProject | undefined>()
  for (const p of projects) {
    if (groups.has(p?.id)) available.set(p.id, available.has(p.id) ? undefined : p)
  }
  for (const [project, ids] of groups) {
    const p = available.get(project)
    if (!p) continue
    const tasks = new Map<string, Mission>()
    for (const [task, mission] of taskMissions(p)) {
      if (ids.has(mission.id)) tasks.set(task, mission)
    }
    if (!tasks.size) continue
    const messages = new Map<string, Mission>()
    for (const [id, task] of messageTaskIds(p.messages)) {
      const mission = tasks.get(task)
      if (mission) messages.set(id, mission)
    }
    result.set(project, { tasks, messages })
  }
  return result
}
