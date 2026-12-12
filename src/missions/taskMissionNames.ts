import type { MissionProject } from './plan'
import { missionChoices } from './missionChoices'

// Display membership even before a run is selected. Build one index for
// all stages and descend through delegation, never arbitrary prerequisites.
export function taskMissionNames(p: MissionProject) {
  const names = new Map<string, string>()
  if (!p.missions?.length) return names
  const children = new Map<string, string[]>()
  for (const t of p.tasks) {
    if (!t.parent) continue
    const siblings = children.get(t.parent)
    if (siblings) siblings.push(t.id)
    else children.set(t.parent, [t.id])
  }
  for (const { mission, name } of missionChoices(p.missions)) {
    for (const { task } of mission.steps) names.set(task, name)
  }
  for (const [id, name] of names) {
    for (const child of children.get(id) ?? []) {
      if (!names.has(child)) names.set(child, name)
    }
  }
  return names
}
