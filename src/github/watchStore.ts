import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { githubRef } from '../../server/github/ref.mjs'
import { decodeWatches, watchLimit, type Watch } from './watch'

// Keep a failed edit and the saved version it came from together, even when
// the GitHub panel unmounts. Another tab can change storage under the fallback.
type Temporary = { base?: string; text: string }
const namespace = 'relay:github-watch:v1:'
const prefixFor = (project: string) => namespace + encodeURIComponent(project) + ':'
const pending = new Map<string, Temporary>()
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())
const inactive = () => () => {}

function subscribe(listener: () => void) {
  listeners.add(listener)
  window.addEventListener('storage', syncTracking)
  window.addEventListener('focus', listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size && !origins.size) window.removeEventListener('storage', syncTracking)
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
  const prefix = prefixFor(project)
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

// Project snapshots don't contain an origin. A successful manual read in this
// tab can rule out another repo, but only the detail reader can authorize it.
const origins = new Map<string, string | null>()
const keyPrefix = (key: string) => key.slice(0, key.indexOf(':', namespace.length) + 1)

// An observation from another tab may follow a remote change. Invalidate
// the hint even while Overview is closed, before storage subscribers run.
function syncTracking({ key, newValue }: StorageEvent) {
  if (key && !key.startsWith(namespace)) return
  if (!key) origins.clear()
  else if (newValue) {
    const prefix = keyPrefix(key)
    if (key !== prefix + origins.get(prefix)) origins.delete(prefix)
  }
  notify()
}

export function noteOrigin(project: string, repo: string | null) {
  const prefix = prefixFor(project)
  const origin = repo?.toLowerCase() ?? null
  if (origins.get(prefix) !== origin) {
    origins.set(prefix, origin)
    notify()
  }
}

type Change = {
  repo: string
  watch: Watch
  temporary: boolean
  originFailed: boolean
  current: () => boolean
}

function collect(projects: string[]) {
  const prefixes = new Map(projects.map((id) => [prefixFor(id), id]))
  const keys = new Set(pending.keys())
  const groups = new Map<string, Change[]>()
  let unavailable = false
  const conflicts: { project: string; repo: string }[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(namespace)) keys.add(key)
    }
  } catch {
    unavailable = true
  }

  for (const key of keys) {
    const prefix = keyPrefix(key)
    const project = prefixes.get(prefix)
    const repo = key.slice(prefix.length)
    if (!project || repo !== repo.toLowerCase()) continue
    try {
      githubRef({ repo, kind: 'issue', number: 1 })
    } catch {
      continue
    }
    const origin = origins.get(prefix)
    if (origin && origin !== repo) continue
    const local = pending.get(key)
    const saved = read(key)
    if (saved === undefined) unavailable = true
    if (local && local.base !== saved) {
      conflicts.push({ project, repo })
      continue
    }
    // The source may have changed before the browser delivers a storage event.
    const current = () => {
      if (origins.get(prefix) === origin && pending.get(key) === local && read(key) === saved) return true
      notify()
      return false
    }
    for (const watch of decodeWatches(local?.text ?? saved ?? '')) {
      if (!watch.current) continue
      const group = groups.get(project) ?? []
      group.push({ repo, watch, temporary: !!local, originFailed: origin === null, current })
      groups.set(project, group)
    }
  }
  return { groups, unavailable, conflicts }
}

// Re-scan only on tracking writes, tab changes or changes of project identity.
// A clock tick or a streaming worker update must not scan browser storage.
export function useWatchChanges(projects: string[]) {
  const ids = JSON.stringify(projects)
  const [snapshot, setSnapshot] = useState<ReturnType<typeof collect>>()
  useLayoutEffect(() => {
    const scope: string[] = JSON.parse(ids)
    const update = () => setSnapshot(collect(scope))
    const unsubscribe = subscribe(update)
    update()
    return unsubscribe
  }, [ids])
  return snapshot
}
