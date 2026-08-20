/** @typedef {Pick<import('../types').Worker, 'id' | 'name' | 'role' | 'branch' | 'cwd'> & { warning?: string }} ImportOwner */

// Capture only the destination the user chose. Keep roster data out of
// imported JSON, and never resolve an owner by a suggested display name.
/** @param {import('../types').Project} project @returns {ImportOwner[]} */
export function importOwners(project) {
  const counts = new Map()
  for (const { id } of project.workers) counts.set(id, (counts.get(id) || 0) + 1)
  return project.workers
    .filter((w) => !w.archived && w.id && counts.get(w.id) === 1)
    .map(({ id, name, role, cwd, branch }) => ({
      id,
      name,
      role,
      cwd: cwd || project.cwd,
      branch: branch || project.branch,
    }))
}

// Keep the old label until a deliberate choice, even after an agent is
// restored. Refreshing one owner must not erase a different stage's warning.
/**
 * @param {Map<string, ImportOwner>} choices
 * @param {ImportOwner[]} active
 * @returns {Map<string, ImportOwner>}
 */
export function reviewOwners(choices, active) {
  let reviewed = choices
  for (const [stage, saved] of choices) {
    if (saved.warning) continue
    const owner = active.find((w) => w.id === saved.id)
    let warning
    if (!owner) warning = saved.name + ' became unavailable.'
    else if (saved.name !== owner.name || saved.role !== owner.role)
      warning = 'The name or role for ' + saved.name + ' changed.'
    else if (saved.cwd !== owner.cwd || saved.branch !== owner.branch)
      warning = 'The checkout for ' + saved.name + ' changed.'
    if (!warning) continue
    if (reviewed === choices) reviewed = new Map(choices)
    reviewed.set(stage, { ...saved, warning })
  }
  return reviewed
}
