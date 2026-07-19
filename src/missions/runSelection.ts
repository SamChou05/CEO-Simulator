import type { Mission, MissionProject } from './plan'
import { missionScope, type MissionScope } from './scope'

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

function matches(scopes: MissionScope[], kind: 'tasks' | 'messages') {
  const rows = new Map<string, Mission>()
  const ambiguous = new Set<string>()
  for (const scope of scopes) {
    for (const id of scope[kind]) {
      if (rows.has(id)) ambiguous.add(id)
      else rows.set(id, scope.mission)
    }
  }
  // A corrupt overlap cannot be attributed to whichever run was picked first.
  for (const id of ambiguous) rows.delete(id)
  return rows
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
    const scopes: MissionScope[] = []
    for (const id of ids) {
      const scope = missionScope(p, id)
      if (scope) scopes.push(scope)
    }
    if (!scopes.length) continue
    const tasks = matches(scopes, 'tasks')
    const messages = matches(scopes, 'messages')
    if (tasks.size || messages.size) result.set(project, { tasks, messages })
  }
  return result
}
