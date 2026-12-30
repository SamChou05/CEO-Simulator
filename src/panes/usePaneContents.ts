import { useMemo, useSyncExternalStore } from 'react'
import { holdBackup, retireBackup } from '../backupLock'
import { protectWork } from '../protectWork'
import { loadContents, recoverContent, saveContent } from './contents'
import type { Content, Layout } from './model'

type Patch = Partial<Pick<Content, 'text' | 'url' | 'messages'>>
type Copy = { key: string; content: Content }
type Pending = Copy & { backupKey?: string; release?: () => void; failure: string }
type Snapshot = {
  contents: Record<string, Content>
  ready: boolean
  dirty: boolean
  failure: string
  copies: Copy[]
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const sessions = new Map<string, ReturnType<typeof createSession>>()

function readCopy(raw: string | null): Content | undefined {
  if (!raw) return
  try {
    const content = JSON.parse(raw)
    if (
      typeof content?.tab === 'string' &&
      uuid.test(content.tab) &&
      Number.isSafeInteger(content.revision) &&
      content.revision >= 0 &&
      typeof content.text === 'string' &&
      typeof content.url === 'string' &&
      Array.isArray(content.messages) &&
      content.messages.every(
        (message: Content['messages'][number]) =>
          (message?.role === 'user' || message?.role === 'assistant') && typeof message.text === 'string',
      )
    )
      return content
  } catch {}
}

function createSession(space: string) {
  const prefix = 'relay:pane-content:v1:' + space + ':'
  const protect = protectWork()
  const listeners = new Set<() => void>()
  const pending = new Map<string, Pending>()
  const writing = new Set<string>()
  const saved: Record<string, Content> = {}
  let channel: BroadcastChannel | undefined
  let snapshot: Snapshot = { contents: {}, ready: false, dirty: false, failure: '', copies: [] }
  let recovery: Copy[] = []
  let readFailure = ''
  let recoveryFailure = ''
  let loading: Promise<void> | undefined
  let refreshAgain = false

  function releaseIfIdle() {
    if (listeners.size || pending.size) return
    window.removeEventListener('storage', onStorage)
    if (sessions.get(space) === session) sessions.delete(space)
  }

  function publish() {
    const contents = { ...saved }
    const copies = recovery.slice()
    let failure = readFailure || recoveryFailure
    for (const { content, key, backupKey, failure: problem } of pending.values()) {
      contents[content.tab] = content
      if (problem) copies.push({ key, content })
      if (key !== backupKey)
        failure =
          'Recovery storage is unavailable. Keep this window open until your edits save.' +
          (problem ? ' ' + problem : '')
      else failure ||= problem
    }
    const dirty = !!pending.size
    snapshot = { contents, ready: snapshot.ready, dirty, failure, copies }
    protect(dirty)
    releaseIfIdle()
    listeners.forEach((listener) => listener())
  }

  function readRecovery() {
    const copies: Copy[] = []
    const own = new Set([...pending.values()].map(({ backupKey }) => backupKey))
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (!key?.startsWith(prefix) || !uuid.test(key.slice(prefix.length)) || own.has(key)) continue
        const content = readCopy(localStorage.getItem(key))
        if (!content) continue
        // A crash may have interrupted cleanup after the transaction committed.
        const original = saved[content.tab]
        const recovered = saved[key.slice(prefix.length)]
        const identical = (row: Content) =>
          row.text === content.text &&
          row.url === content.url &&
          JSON.stringify(row.messages) === JSON.stringify(content.messages)
        if (recovered && identical(recovered)) {
          // Retry interrupted cleanup while the durable copy still matches.
          // Removing keys during enumeration can skip the next draft.
          queueMicrotask(() => {
            void retireBackup({ key, raw: JSON.stringify(content) }).catch(() => {})
          })
          continue
        }
        if (original?.revision > content.revision && identical(original)) continue
        copies.push({ key, content })
      }
      recovery = copies
      recoveryFailure = ''
    } catch {
      recoveryFailure = 'Could not check for local recovery copies.'
    }
  }

  async function load() {
    do {
      refreshAgain = false
      try {
        const rows = await loadContents(space)
        for (const [tab, row] of Object.entries(rows)) {
          if (!saved[tab] || row.revision > saved[tab].revision) saved[tab] = row
        }
        snapshot = { ...snapshot, ready: true }
        readFailure = ''
      } catch {
        readFailure = 'Could not load pane contents. Retry to check the saved versions.'
      }
      readRecovery()
      publish()
    } while (refreshAgain)
    loading = undefined
  }

  function refresh() {
    if (loading) refreshAgain = true
    else loading = load()
    return loading
  }

  function announce() {
    try {
      const sender = channel ?? new BroadcastChannel('relay:pane-content:v1')
      sender.postMessage(space)
      if (!channel) sender.close()
    } catch {
      // Focus also refreshes the authoritative IndexedDB snapshot.
    }
  }

  function onStorage(event: StorageEvent) {
    if (event.newValue !== null || !event.key?.startsWith(prefix)) return
    for (const draft of pending.values()) {
      if (draft.backupKey !== event.key) continue
      // Another window can discard its recovery item while this one still
      // has the draft open. Keep protecting the live editor's current text.
      draft.release?.()
      draft.release = undefined
      draft.backupKey = undefined
      draft.key = prefix + crypto.randomUUID()
      backup(draft)
      publish()
      return
    }
    if (recovery.some((copy) => copy.key === event.key)) {
      recovery = recovery.filter((copy) => copy.key !== event.key)
      publish()
    }
  }

  function remove(key: string) {
    try {
      localStorage.removeItem(key)
      return true
    } catch {
      recoveryFailure = 'Could not remove a local recovery copy.'
      return false
    }
  }

  function backup(draft: Pending) {
    // A recovery key is immutable. Even a stale discard from another window
    // can only remove the exact draft that window saw.
    if (draft.key === draft.backupKey) return
    const release = holdBackup(draft.key)
    try {
      localStorage.setItem(draft.key, JSON.stringify(draft.content))
      if (draft.backupKey) remove(draft.backupKey)
      draft.release?.()
      draft.backupKey = draft.key
      draft.release = release
    } catch {
      release?.()
      // Keep the last durable version until its replacement is safe.
    }
  }

  async function flush(tab: string) {
    if (writing.has(tab)) return
    writing.add(tab)
    try {
      while (pending.has(tab)) {
        const submitted = pending.get(tab)!
        let result: Content
        try {
          result = await saveContent(space, submitted.content)
        } catch (error) {
          const conflict = error instanceof Error && error.name === 'StaleContentError'
          // Load the winning version before offering to discard the local edit.
          if (conflict) await refresh()
          const latest = pending.get(tab)!
          if (!conflict && latest !== submitted) continue
          latest.failure = conflict
            ? 'Another window changed this tab. Open Recovery to keep both versions or return to the saved one.'
            : 'Could not save pane edits. Retry or copy your work before discarding it.'
          backup(latest)
          break
        }
        if (!saved[tab] || result.revision > saved[tab].revision) saved[tab] = result
        const latest = pending.get(tab)!
        if (latest === submitted) {
          if (latest.backupKey) remove(latest.backupKey)
          latest.release?.()
          pending.delete(tab)
        } else {
          // Only our own successful write advances a queued edit's base.
          latest.content = { ...latest.content, revision: result.revision }
        }
      }
    } finally {
      writing.delete(tab)
      publish()
      announce()
    }
  }

  function change(tab: string, patch: Patch, expected?: Pick<Content, 'revision' | 'url'>) {
    if (!uuid.test(tab)) return false
    const prior = pending.get(tab)
    const base = prior?.content ?? saved[tab] ?? { tab, revision: 0, text: '', url: '', messages: [] }
    // A refresh may have advanced the store before the clicked control
    // has rerendered. Never apply a bookmark action to that unseen revision.
    if (expected && (expected.revision !== base.revision || expected.url !== base.url)) return false
    const content = {
      tab,
      revision: base.revision,
      text: patch.text ?? base.text,
      url: patch.url ?? base.url,
      messages: patch.messages ? structuredClone(patch.messages) : base.messages,
    }
    const draft = {
      key: prefix + crypto.randomUUID(),
      content,
      backupKey: prior?.backupKey,
      release: prior?.release,
      failure: '',
    }
    backup(draft)
    pending.set(tab, draft)
    publish()
    void flush(tab)
    return true
  }

  function retry() {
    for (const [tab, draft] of pending) {
      if (writing.has(tab)) continue
      draft.failure = ''
      backup(draft)
      void flush(tab)
    }
    publish()
    void refresh()
  }

  async function recover(key: string, base: Layout) {
    const copy = snapshot.copies.find((item) => item.key === key)
    if (!copy || !key.startsWith(prefix) || base.space !== space)
      throw new Error('This copy changed. Check Recovery again.')
    const { content } = copy
    const { tab } = content
    const local = pending.get(tab)
    const own = local?.key === key
    async function commit() {
      if (own) {
        if (writing.has(tab) || pending.get(tab) !== local)
          throw new Error('This editor changed. Check Recovery again.')
      } else if (localStorage.getItem(key) !== JSON.stringify(content)) {
        void refresh()
        throw new Error('The local copy changed. Check Recovery again.')
      }
      const id = key.slice(prefix.length)
      const next = await recoverContent(base, id, content)
      // Keep the committed text visible even if the next read fails.
      saved[id] ??= { ...content, tab: id, revision: 1 }
      // Only retire the exact version that committed. The editor can have
      // changed again while the storage transaction was pending.
      if (own && pending.get(tab) === local && !writing.has(tab)) {
        if (local.backupKey) remove(local.backupKey)
        local.release?.()
        pending.delete(tab)
      } else if (!own) {
        remove(key)
        recovery = recovery.filter((item) => item.key !== key)
      }
      publish()
      announce()
      await refresh()
      return next
    }
    if (own || !navigator.locks) return commit()
    return navigator.locks.request(key, { ifAvailable: true }, (lock) => {
      if (!lock)
        throw new Error('This draft is open in another window. Recover it there or close that window first.')
      return commit()
    })
  }

  async function discard(key: string) {
    const copy = snapshot.copies.find((item) => item.key === key)
    if (!copy) return
    const tab = copy.content.tab
    const local = pending.get(tab)
    if (local?.key === key) {
      if (writing.has(tab)) return 'The editor is saving this draft. Wait for it to finish.'
      if (local.backupKey && !remove(local.backupKey)) return recoveryFailure
      local.release?.()
      pending.delete(tab)
    } else {
      try {
        const result = await retireBackup({ key, raw: JSON.stringify(copy.content) })
        if (result === 'open')
          return 'This draft is open in another window. Discard it there or keep it for recovery.'
        if (result === 'changed') {
          void refresh()
          return 'The local copy changed. Check the latest text before discarding.'
        }
      } catch {
        return 'Could not discard this copy. Try again.'
      }
      recovery = recovery.filter((item) => item.key !== key)
    }
    publish()
    announce()
    void refresh()
  }

  function subscribe(listener: () => void) {
    listeners.add(listener)
    if (listeners.size === 1) {
      sessions.set(space, session)
      try {
        channel = new BroadcastChannel('relay:pane-content:v1')
        channel.onmessage = ({ data }) => {
          if (data === space) void refresh()
        }
      } catch {}
      window.addEventListener('focus', refresh)
      window.addEventListener('pageshow', refresh)
      window.addEventListener('storage', onStorage)
      void refresh()
    }
    return () => {
      listeners.delete(listener)
      if (listeners.size) return
      window.removeEventListener('focus', refresh)
      window.removeEventListener('pageshow', refresh)
      channel?.close()
      channel = undefined
      // Pending writes, including memory-only failures, outlive their renderer.
      releaseIfIdle()
    }
  }

  // Keep the store subscribed across workspace switches. Each chat only
  // waits for its own writes, never a busy editor in another pane.
  function drain(tab: string) {
    if (!writing.has(tab)) return
    return new Promise<void>((resolve) => {
      function finish() {
        if (writing.has(tab)) return
        listeners.delete(finish)
        resolve()
      }
      listeners.add(finish)
    })
  }

  const chatStore = {
    refresh,
    retain: () => subscribe(() => {}),
    async checkpoint(tab: string) {
      await drain(tab)
      await refresh()
      await drain(tab)
      if (readFailure || pending.has(tab))
        throw new Error('Check this chat’s saved copy before sending again.')
      return saved[tab]
    },
  }
  const session = {
    chatStore,
    subscribe,
    snapshot: () => snapshot,
    refresh,
    retry,
    change,
    recover,
    discard,
    settled: () => snapshot.ready && !pending.size && !readFailure,
  }
  return session
}

export function usePaneContents(space: string) {
  const session = useMemo(() => sessions.get(space) ?? createSession(space), [space])
  const snapshot = useSyncExternalStore(session.subscribe, session.snapshot)
  const { change, refresh, retry, discard, settled } = session
  return {
    ...snapshot,
    change,
    refresh,
    retry,
    discard,
    recover: session.recover,
    settled,
    chatStore: session.chatStore,
  }
}
