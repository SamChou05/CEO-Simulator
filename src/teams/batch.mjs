import { resolveNames } from './presets.mjs'

/**
 * @typedef {import('../types').Project} Project
 * @typedef {import('./presets.mjs').Preset} Preset
 * @typedef {import('./create.mjs').Creation | {status:'found', id:string, error?:never}} Result
 * @typedef {{slot:number,member:import('./presets.mjs').Role,result:Result,attemptedName?:string}} Row
 */

// A closed modal stops dispatch, but the current worker request can still finish.
// Keep its result in this tab until the operator has seen and dismissed the batch.
/** @type {Map<string, ReturnType<typeof batch>>} */
const attempts = new Map()

/** @param {Project} project @param {Preset} preset @param {string} key */
function batch(project, preset, key) {
  /** @type {Set<() => void>} */
  const listeners = new Set()
  /** @type {Row[]} */
  let rows = resolveNames(preset.members, project.workers).map((member, slot) => ({
    slot,
    member,
    result: { status: 'pending' },
  }))
  return {
    preset,
    read: () => rows,
    /** @param {() => void} listener */
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    /** @param {Row[]} next */
    update(next) {
      rows = next
      if (rows.some((r) => r.result.status !== 'pending')) attempts.set(key, this)
      for (const listener of listeners) listener()
    },
    dismiss() {
      if (attempts.get(key) === this) attempts.delete(key)
    },
  }
}

/** @param {Project} project @param {Preset} preset */
export function previewBatch(project, preset) {
  const key = JSON.stringify([project.id, preset.id])
  const previous = attempts.get(key)
  if (
    previous &&
    (previous.read().some((r) => r.result.status === 'creating') ||
      JSON.stringify(previous.preset) === JSON.stringify(preset))
  )
    return previous
  return batch(project, preset, key)
}

// A lost response cannot prove authorship. Show the matching roster entry
// separately from confirmed requests and never send the same name again.
/** @param {Row[]} rows @param {Project['workers']} workers @returns {Row[]} */
export function reconcileRows(rows, workers) {
  const failed = rows.find((row) => row.result.status === 'failed')
  if (!failed) return rows
  const match = workers.find(
    (w) => !w.archived && w.name.toLowerCase() === failed.attemptedName?.toLowerCase(),
  )
  if (!match) return rows
  return rows.map((row) => (row === failed ? { ...row, result: { status: 'found', id: match.id } } : row))
}
