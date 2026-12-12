/** @typedef {{ total: number }} Counts */
/** @typedef {Record<string, Counts> | (Counts & {root: string})[]} Roots */

/**
 * The ledger creates each root on its first turn. An absent root contributes
 * zero, but a missing ledger or an invalid lifetime count leaves usage unknown.
 * @param {import('../types').Project & { usage?: { roots?: Roots } }} project
 * @param {import('./plan').Mission} mission
 * @returns {number | undefined}
 */
export function missionTurns(project, mission) {
  const roots = project.usage?.roots
  if (!roots || typeof roots !== 'object') return
  const keys = new Set(mission.steps.map(({ task }) => 'task:' + task))
  const rows = Array.isArray(roots)
    ? roots
    : Object.entries(roots).map(([root, counts]) => ({ root, total: counts?.total }))
  const seen = new Map()
  let used = 0
  for (const row of rows) {
    if (typeof row?.root !== 'string') return
    const { root, total } = row
    if (!keys.has(root)) continue
    if (!Number.isSafeInteger(total) || total < 0) return
    if (seen.has(root)) {
      if (seen.get(root) !== total) return
      continue
    }
    seen.set(root, total)
    used += total
  }
  if (Number.isSafeInteger(used)) return used
}
