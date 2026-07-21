import type { MissionProject } from './plan'
import { missionChoices } from './missionChoices'
import { taskMissions } from './scope'

export function taskMissionNames(p: MissionProject) {
  const names = new Map<string, string>()
  if (!p.missions?.length) return names
  const labels = new Map(missionChoices(p.missions).map(({ mission, name }) => [mission, name]))
  for (const [task, mission] of taskMissions(p)) {
    const name = labels.get(mission)
    if (name) names.set(task, name)
  }
  return names
}
