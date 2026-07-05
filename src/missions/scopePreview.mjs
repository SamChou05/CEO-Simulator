/** @typedef {import('./plan').Step} Step */
/** @typedef {import('../types').Project} Project */
/** @typedef {import('../types').Task} Task */
/** @typedef {{stage: number, otherStage?: number, task?: Task, checking?: boolean, path: string, otherPath: string}} Conflict */

// Match Relay's declared path boundaries. An extra slash lets us test both
// equality and folder ancestry with startsWith, without matching src to src2.
function paths(files) {
  return String(files || '')
    .split(/[,\n]/)
    .map((v) => v.trim().replace(/^\.\//, '').replace(/\/$/, ''))
    .filter(Boolean)
    .map((v) => v + '/')
    .sort()
}

// A sorted merge avoids comparing every file in one scope to every other file.
function overlap(left, right) {
  let i = 0,
    j = 0
  while (i < left.length && j < right.length) {
    const a = left[i],
      b = right[j]
    if (a.startsWith(b) || b.startsWith(a)) return { path: a.slice(0, -1), otherPath: b.slice(0, -1) }
    if (a < b) i++
    else j++
  }
}

/**
 * Compare independent work in the same checkout. Stage numbers follow the
 * editor's order. This snapshot cannot predict which tasks will run together.
 * @param {Project} p
 * @param {Step[]} steps
 * @returns {{conflicts: Conflict[], unknown: number[]}}
 */
export function scopePreview(p, steps) {
  const owners = new Map(p.workers.filter((w) => !w.archived).map((w) => [w.id, w]))
  const shared = p.cwd || (p.demo ? Symbol('demo') : undefined)
  const dependencies = new Map(steps.map((s) => [s.id, s.deps]))
  const unknown = [],
    conflicts = []
  const planned = steps.map((s, index) => {
    const owner = owners.get(s.worker)
    const checkout = owner && (owner.cwd || shared)
    const files = paths(s.files)
    if (!checkout || !files.length) unknown.push(index + 1)
    const after = new Set(s.deps)
    for (const id of after) {
      for (const dep of dependencies.get(id) || []) after.add(dep)
    }
    return { id: s.id, stage: index + 1, owner, checkout, files, after }
  })
  const active = []
  for (const task of p.tasks) {
    const owner = owners.get(task.worker)
    if (!owner || !task.files) continue
    const checking = owner.run?.checking && owner.run.task === task.id
    if (!checking && task.status !== 'working' && task.status !== 'blocked') continue
    active.push({ task, owner, checkout: owner.cwd || shared, files: paths(task.files), checking })
  }
  for (const { id, stage, owner, checkout, files, after } of planned) {
    if (!checkout || !files.length) continue
    for (const other of planned.slice(stage)) {
      if (owner === other.owner || checkout !== other.checkout) continue
      if (after.has(other.id) || other.after.has(id)) continue
      const match = overlap(files, other.files)
      if (match) conflicts.push({ stage, otherStage: other.stage, ...match })
    }
    for (const other of active) {
      if (owner === other.owner || checkout !== other.checkout) continue
      const match = overlap(files, other.files)
      if (match)
        conflicts.push({ stage, task: other.task, ...match, ...(other.checking && { checking: true }) })
    }
  }
  return { conflicts, unknown }
}
