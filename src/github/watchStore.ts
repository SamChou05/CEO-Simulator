import { useMemo, useSyncExternalStore } from 'react'
import { decodeWatches, watchLimit, type Watch } from './watch'

// Keep a failed edit and the saved version it came from together, even when
// the GitHub panel unmounts. Another tab can change storage under the fallback.
type Temporary = { base?: string; text: string }
const pending = new Map<string, Temporary>()
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())
const inactive = () => () => {}

function subscribe(listener: () => void) {
  listeners.add(listener)
  window.addEventListener('storage', listener)
  window.addEventListener('focus', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
    window.removeEventListener('focus', listener)
  }
}

function read(key: string) {
  if (!key) return ''
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return undefined
  }
}

function write(key: string, text: string) {
  try {
    if (text) localStorage.setItem(key, text)
    else localStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}

const encode = (rows: Watch[]) => (rows.length ? JSON.stringify(rows) : '')

// Adopt the saved version of any item changed elsewhere. Keep independent
// edits in memory, without writing back an older copy of the saved roster.
function reconcile(local: Temporary, saved: string) {
  const before = decodeWatches(local.base ?? '')
  const tab = decodeWatches(local.text)
  const disk = decodeWatches(saved)
  const prior = (row: Watch) => before.find((entry) => entry.number === row.number)
  const retained = disk.flatMap((row) =>
    JSON.stringify(prior(row)) === JSON.stringify(row)
      ? tab.filter((entry) => entry.number === row.number)
      : [row],
  )
  const added = tab.filter((row) => !prior(row) && !disk.some((entry) => entry.number === row.number))
  const merged = [...retained, ...added].slice(0, watchLimit)
  // Include tab-only additions that no longer fit the per-repository limit.
  const numbers = new Set([...before, ...tab].map((row) => row.number))
  const replaced = [...numbers].filter((number) => {
    const value = (rows: Watch[]) => JSON.stringify(rows.find((row) => row.number === number))
    return value(tab) !== value(before) && value(tab) !== value(merged)
  })
  return { text: encode(merged), replaced }
}

export function useWatchStore(project: string, repo?: string) {
  const prefix = 'relay:github-watch:v1:' + encodeURIComponent(project) + ':'
  const key = repo ? prefix + repo.toLowerCase() : ''
  const listen = key ? subscribe : inactive
  const saved = useSyncExternalStore(listen, () => read(key))
  const local = useSyncExternalStore(listen, () => pending.get(key))
  const text = local?.text ?? saved
  const records = useMemo(() => decodeWatches(text ?? ''), [text])
  const conflict = !!local && saved !== local.base

  // Recheck at the click or completion, before a delayed storage event.
  function current() {
    if (read(key) === saved && pending.get(key) === local) return true
    notify()
    return false
  }
  const synchronized = () => !conflict && current()

  function save(rows: Watch[]) {
    if (!key || !synchronized()) return false
    const text = encode(rows)
    // Never overwrite a key if the prior value was unreadable.
    if (saved !== undefined && write(key, text)) pending.delete(key)
    else pending.set(key, { base: saved, text })
    notify()
    return true
  }

  const recovery = local && conflict && saved !== undefined ? reconcile(local, saved) : undefined
  function recover() {
    if (!recovery || saved === undefined || !current()) return
    if (recovery.text === encode(decodeWatches(saved))) pending.delete(key)
    else pending.set(key, { base: saved, text: recovery.text })
    notify()
  }

  return {
    prefix,
    key,
    records,
    save,
    synchronized,
    temporary: !!local,
    unreadable: saved === undefined,
    conflict,
    recovery: recovery && { replaced: recovery.replaced, apply: recover },
  }
}
