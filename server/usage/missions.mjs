const enabled = (mission) => mission.turnLimit > 0

export const hasUsageLimits = (p) => !!p.usage?.limits || !!p.usage?.ceilings || !!p.missions?.some(enabled)

// Only the recorded step assignments belong to a mission. Their lifetime
// counters already include delegated work, retries and peer delivery turns.
function allowance(p, mission) {
  const roots = new Set(mission.steps.map(({ task }) => 'task:' + task))
  let total = 0
  for (const root of roots) total += p.usage?.roots[root]?.total ?? 0
  return { roots, total }
}

export function missionForRoot(p, root) {
  if (!root?.startsWith('task:')) return
  const task = root.slice(5)
  const mission = p.missions?.find((m) => enabled(m) && m.steps.some((step) => step.task === task))
  if (mission) return { id: mission.id, turnLimit: mission.turnLimit, ...allowance(p, mission) }
}

export function missionSnapshot(p) {
  return (p.missions ?? []).filter(enabled).map((mission) => ({
    id: mission.id,
    goal: mission.goal,
    turnLimit: mission.turnLimit,
    total: allowance(p, mission).total,
  }))
}

export function increaseMission(p, { missionId, total, turnLimit, additional }, waits) {
  const mission = p.missions?.find((m) => m.id === missionId && enabled(m))
  if (
    !mission ||
    mission.turnLimit !== turnLimit ||
    allowance(p, mission).total !== total ||
    !waits.some((wait) => wait.kind === 'mission' && wait.mission === missionId)
  )
    throw new Error('This mission budget has changed. Review the latest usage before increasing it.')
  if (!Number.isSafeInteger(additional) || additional <= 0 || turnLimit + additional > 1_000_000)
    throw new Error('Add a positive whole number of turns, up to a mission total of 1,000,000.')

  const goal = (mission.goal || mission.id).slice(0, 100)
  mission.turnLimit += additional
  return (
    'Raised the mission limit for “' + goal + '” from ' + turnLimit + ' to ' + mission.turnLimit + ' turns'
  )
}
