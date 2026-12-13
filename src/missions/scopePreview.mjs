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

/** @param {Project} p @param {Step[]} steps */
function scopeRows(p, steps) {
  const owners = new Map(p.workers.filter((w) => !w.archived).map((w) => [w.id, w]))
  const shared = p.cwd || (p.demo ? Symbol('demo') : undefined)
  const dependencies = new Map(steps.map((s) => [s.id, s.deps]))
  const planned = steps.map((s, index) => {
    const owner = owners.get(s.worker)
    const checkout = owner && (owner.cwd || shared)
    const files = paths(s.files)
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
  return { planned, active }
}

function independent(a, b) {
  return !a.after.has(b.id) && !b.after.has(a.id)
}

/**
 * Compare independent work in the same checkout. Stage numbers follow the
 * editor's order. This snapshot cannot predict which tasks will run together.
 * @param {Project} p
 * @param {Step[]} steps
 * @returns {{conflicts: Conflict[], unknown: number[]}}
 */
export function scopePreview(p, steps) {
  const { planned, active } = scopeRows(p, steps)
  const unknown = [],
    conflicts = []
  for (const row of planned) {
    const { stage, owner, checkout, files } = row
    if (!checkout || !files.length) {
      unknown.push(stage)
      continue
    }
    for (const other of planned.slice(stage)) {
      if (owner === other.owner || checkout !== other.checkout) continue
      if (!independent(row, other)) continue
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

/**
 * Compare unpinned stages as one reassignment. Find potential overlaps once
 * per owner, then check only the candidate's checkout and queue identity.
 * @param {Project} p
 * @param {Step[]} steps
 * @param {Set<number>} moving
 */
export function assignmentScopes(p, steps, moving) {
  const { planned, active } = scopeRows(p, steps)
  const fixed = planned.filter((row) => !moving.has(row.stage))
  const conflicts = []
  let missing
  for (const row of planned) {
    const { stage, files } = row
    if (!moving.has(stage)) continue
    if (!files.length) {
      missing ??= stage
      continue
    }
    for (const other of fixed) {
      if (other.owner && independent(row, other) && overlap(files, other.files))
        conflicts.push({ stage, checkout: other.checkout, worker: other.owner.id, otherStage: other.stage })
    }
    for (const other of active) {
      if (overlap(files, other.files))
        conflicts.push({ stage, checkout: other.checkout, worker: other.owner.id, checking: other.checking })
    }
  }
  return { conflicts, missing }
}
