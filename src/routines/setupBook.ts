import { useEffect, useSyncExternalStore } from 'react'
import { protectWork } from '../protectWork'
import {
  deleteSetup,
  listSetups,
  readDraft,
  readSetup,
  writeSetup,
  type Setup,
  type SetupDraft,
} from './setupStore'

// Keep in-flight saves alive when Today is unmounted. Never replace the open
// editor from a background refresh. A stale write gets its own independent ID.
type Entry = {
  row: SetupDraft
  saved?: SetupDraft
  saving?: Promise<void>
  removing?: boolean
  temporary?: boolean
  conflict?: boolean
  stale?: boolean
}
const viewKey = 'relay:setup:view'
const pendingKey = 'relay:setup:pending'
const legacyKey = 'relay:routine-setup'
const protect = protectWork()
const listeners = new Set<() => void>()
let entries: Entry[] = []
let current: Entry | undefined
let recent: string | undefined
let ready = false
let unavailable = false
let revision = 0
let loading = 0
let channel: BroadcastChannel | undefined
try {
  channel = new BroadcastChannel('relay:setups')
  channel.onmessage = () => void refresh()
} catch {}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function changed() {
  const pending = entries.filter((e) => e.saving || e.temporary)
  protect(!!pending.length || entries.some((e) => e.removing))
  // Bridge a reload during a write. Once committed only the editor pointer
  // remains in the tab, so discarding in a second window is respected.
  try {
    if (pending.length)
      sessionStorage.setItem(pendingKey, JSON.stringify(pending.map(({ row, saved }) => ({ row, saved }))))
    else sessionStorage.removeItem(pendingKey)
    if (current) {
      const key = current.row.updated
        ? current.row.id
        : current.row.setup.appName === undefined
          ? 'new'
          : 'app'
      sessionStorage.setItem(viewKey, key)
    } else if (recent) sessionStorage.setItem(viewKey, 'chat:' + recent)
    else sessionStorage.removeItem(viewKey)
    sessionStorage.removeItem(legacyKey)
    sessionStorage.removeItem('relay:home-chat')
  } catch {}
  revision++
  for (const notify of listeners) notify()
}

function make(setup: Setup): Entry {
  return { row: { id: crypto.randomUUID(), updated: 0, setup } }
}

function save(entry: Entry) {
  entry.saving ??= Promise.resolve().then(() => flush(entry))
  changed()
  return entry.saving
}

async function flush(entry: Entry) {
  try {
    while (entry.saved !== entry.row) {
      const row = entry.row
      if (await writeSetup(row, entry.saved)) {
        entry.saved = row
        entry.temporary = false
      } else {
        if (!entry.saved) throw Error('Could not create setup.')
        const id = crypto.randomUUID()
        if (recent === entry.row.id) recent = id
        entry.row = { ...entry.row, id }
        entry.saved = undefined
        entry.stale = false
        entry.conflict = true
        changed()
      }
    }
    channel?.postMessage(null)
  } catch {
    entry.temporary = true
  } finally {
    entry.saving = undefined
    changed()
    if (entry.conflict && !entry.temporary) void refresh()
  }
}

function update(entry: Entry, setup: Setup) {
  entry.row = { id: entry.row.id, updated: Math.max(Date.now(), entry.row.updated + 1), setup }
  return save(entry)
}

function start(setup: Setup) {
  entries = entries.filter((e) => e.row.updated)
  current = make(setup)
  recent = undefined
  entries.unshift(current)
  if (setup.routine || setup.appName || setup.prompt) update(current, setup)
  else changed()
}

function restoreTab() {
  let view: string | null = null
  let legacy: Setup | undefined
  let wasChat = false
  const recover: Entry[] = []
  try {
    view = sessionStorage.getItem(viewKey)
    wasChat = sessionStorage.getItem('relay:home-chat') === 'true'
    legacy = readSetup(JSON.parse(sessionStorage.getItem(legacyKey) ?? 'null'))
    const pending = JSON.parse(sessionStorage.getItem(pendingKey) ?? '[]')
    if (Array.isArray(pending))
      for (const item of pending) {
        const row = readDraft(item?.row)
        if (!row?.updated) continue
        const saved = readDraft(item?.saved)
        const prior = entries.find((e) => e.row.id === row.id)
        if (prior && JSON.stringify(prior.row.setup) === JSON.stringify(row.setup)) continue
        // Retry against the exact version this tab edited. If another window
        // changed or removed it, the normal write check will fork a copy.
        const entry: Entry = {
          row,
          saved: saved?.id === row.id && saved.updated < row.updated ? saved : undefined,
        }
        if (prior && entry.saved) entries.splice(entries.indexOf(prior), 1)
        else if (prior) {
          entry.row = { ...row, id: crypto.randomUUID() }
          entry.conflict = true
          if (view === row.id) view = entry.row.id
          if (view === 'chat:' + row.id) view = 'chat:' + entry.row.id
        }
        entries.push(entry)
        recover.push(entry)
      }
  } catch {}
  if (view?.startsWith('chat:')) recent = view.slice(5)
  else if (view === 'new' || view === 'app')
    start(view === 'app' ? { prompt: '', appName: '' } : { prompt: '' })
  else if (view) current = entries.find((e) => e.row.id === view)
  else if (legacy && (!wasChat || legacy.prompt || legacy.routine || legacy.appName)) {
    start(legacy)
    if (wasChat) closeEditor()
  }
  for (const entry of recover) void save(entry)
}

async function refresh() {
  const ticket = ++loading
  const at = revision
  try {
    const rows = await listSetups()
    if (ticket !== loading || at !== revision) return
    unavailable = false
    if (current?.saved && !current.saving && !current.removing) {
      const stored = rows.find((row) => row.id === current?.row.id)
      current.stale = !stored || stored.updated !== current.saved.updated
    }
    const keep = entries.filter((e) => e === current || e.saving || e.removing || e.temporary)
    const ids = new Set(keep.map((e) => e.row.id))
    entries = [...keep, ...rows.filter((row) => !ids.has(row.id)).map((row) => ({ row, saved: row }))]
  } catch {
    if (ticket !== loading) return
    unavailable = true
  }
  if (!ready) {
    ready = true
    restoreTab()
  }
  changed()
}

function closeEditor() {
  recent = current?.row.updated ? current.row.id : undefined
  current = undefined
  entries = entries.filter((e) => e.row.updated)
  changed()
  void refresh()
}

async function remove(entry: Entry, completed = false) {
  if (entry.removing || current !== entry) return false
  entry.removing = true
  changed()
  try {
    await entry.saving
    if (entry.saved && !(await deleteSetup(entry.saved)) && !completed) {
      entry.stale = true
      return false
    }
    entries = entries.filter((e) => e !== entry)
    current = undefined
    recent = undefined
    channel?.postMessage(null)
    return true
  } finally {
    entry.removing = false
    changed()
    void refresh()
  }
}

export function useSetupBook() {
  useSyncExternalStore(subscribe, () => revision)
  useEffect(() => {
    void refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  const editor = current
  const drafts = entries.filter((e) => e.row.updated && !e.removing).map((e) => e.row)
  return {
    ready,
    unavailable,
    editor,
    drafts,
    start,
    refresh,
    recent: drafts.find((row) => row.id === recent),
    temporary: entries.some((e) => e.temporary),
    open(id: string) {
      const entry = entries.find((e) => e.row.id === id && !e.removing)
      if (!entry || current) return
      current = entry
      recent = undefined
      changed()
    },
    close: closeEditor,
    write(setup: Setup) {
      if (editor && editor === current && !editor.removing) return update(editor, setup)
    },
    retry: () => {
      if (editor?.temporary) void save(editor)
    },
    async remove(completed = false) {
      if (!editor) return false
      return remove(editor, completed)
    },
  }
}
