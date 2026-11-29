import { portablePreset, readPresets, starters, validatePreset } from './presets.mjs'

/** @typedef {import('./presets.mjs').Preset} Preset */

// useLocalText keeps failed writes in memory and hides subsequent storage updates.
// Remember which durable version those edits were based on until a write succeeds.
/** @type {Map<string, {base: string | undefined, text: string}>} */
const temporary = new Map()

/** @param {string} key */
function persisted(key) {
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return undefined
  }
}

/**
 * Keep each read/check/write inside one cross-tab lock. The rendered list can
 * already be stale by the time a save or delete reaches this callback.
 * @param {string} key
 * @param {{text: string, temporary: boolean, setText: (value: string) => void}} store
 * @param {Preset | undefined} expected Original version for edit or delete.
 * @param {Preset | undefined} next New version, or undefined for delete.
 * @param {() => boolean} [sourceCurrent] Recheck a capture after waiting for the storage lock.
 * @returns {Promise<void>}
 */
export async function commitLibrary(key, store, expected, next, sourceCurrent) {
  function commit() {
    if (sourceCurrent && !sourceCurrent())
      throw new Error('The capture changed while saving. Review the agents and rules before trying again.')
    const latest = persisted(key)
    const pending = temporary.get(key)
    if ((pending && latest !== pending.base) || (!pending && store.temporary))
      throw new Error('The saved library changed. Export temporary presets before reloading this tab.')

    const saved = readPresets(pending?.text ?? latest ?? store.text)
    const id = expected?.id ?? next?.id
    const current = saved.find((item) => item.id === id)
    if (!id || (next && next.id !== id) || starters.some((item) => item.id === id))
      throw new Error('Choose a new preset ID.')
    if (expected) {
      const original = readPresets(JSON.stringify([expected]))[0]
      if (!current || JSON.stringify(current) !== JSON.stringify(original))
        throw new Error('This preset changed in another tab. Review the latest version before continuing.')
    } else if (current) {
      throw new Error('This preset already exists in the library.')
    }
    const remaining = saved.filter((item) => item.id !== id)
    if (next) {
      const issue = validatePreset(next, [...remaining, ...starters])
      if (issue) throw new Error(issue)
      remaining.unshift(portablePreset(next))
    }
    const text = JSON.stringify(remaining)
    store.setText(text)
    if (persisted(key) === text) temporary.delete(key)
    else temporary.set(key, { base: latest, text })
  }
  const locks = globalThis.navigator?.locks
  if (locks) await locks.request(key, commit)
  else commit()
}
