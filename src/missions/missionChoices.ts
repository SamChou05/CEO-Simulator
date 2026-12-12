import { uniqueById } from '../records'
import type { Mission } from './plan'

export const allMissions = 'All missions'
const launchTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export { uniqueById }

function compactName(goal: string) {
  const name = goal.replace(/\s+/g, ' ').trim()
  if (name.length <= 84) return name
  const points = Array.from(name)
  return points.length <= 84 ? name : points.slice(0, 64).join('') + '…' + points.slice(-18).join('')
}

// Runs arrive newest first. Number repeated names from the oldest so an
// existing run keeps its number when the same workflow launches again.
export function missionChoices(missions: Mission[] = []) {
  const counts = new Map<string, number>()
  const rows = uniqueById(missions)
    .reverse()
    .map((mission) => {
      const goal = (typeof mission.goal === 'string' && compactName(mission.goal)) || 'Untitled mission'
      const run = (counts.get(goal) ?? 0) + 1
      counts.set(goal, run)
      return { mission, goal, run }
    })
  return rows.reverse().map(({ mission, goal, run }) => {
    const repeated = counts.get(goal)! > 1 || goal === allMissions
    const time = new Date(mission.at)
    const timestamp = Number.isFinite(time.getTime()) ? launchTime.format(time) : 'Time unavailable'
    const name = repeated ? 'Run ' + run + ' · ' + goal : goal
    const label = repeated ? name + ' · ' + timestamp : name
    return { mission, label, name, timestamp }
  })
}
