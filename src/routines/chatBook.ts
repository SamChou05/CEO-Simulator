import { useEffect, useSyncExternalStore } from 'react'
import { chatRequest, validChatSource } from './chatRequest'
import { deskRequest } from '../desks/data'
import { deleteChat, listChats, writeChat, type Chat, type ChatSource, type DraftVersion } from './chatStore'

// Keep requests and writes attached to their conversation while a different
// thread or workspace is on screen. Only the selected ID goes in tab storage.
type Thread = {
  chat: Chat
  saved?: Chat
  saving?: boolean
  removing?: boolean
  job?: AbortController
  error?: string
  conflict?: boolean
  temporary?: boolean
}

function blank(): Thread {
  return { chat: { id: crypto.randomUUID(), updated: 0, draft: '', turns: [] } }
}
const pointer = 'relay:chat:active'
const listeners = new Set<() => void>()
let current: Thread | undefined
let threads: Thread[] = []
let revision = 0
let ready = false
let unavailable = false
let loading = 0

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function warn(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = true
}
function changed() {
  if (threads.some((t) => t.saving || t.temporary)) window.addEventListener('beforeunload', warn)
  else window.removeEventListener('beforeunload', warn)
  revision++
  for (const notify of listeners) notify()
}
function remember() {
  try {
    if (current) sessionStorage.setItem(pointer, current.chat.id)
    else sessionStorage.removeItem(pointer)
  } catch {}
}
function select(thread?: Thread) {
  if (thread?.removing) return
  threads = threads.filter((t) => t.chat.updated || t === thread)
  current = thread ?? blank()
  if (!thread) threads.unshift(current)
  remember()
  changed()
}

async function refresh() {
  const ticket = ++loading
  const start = revision
  try {
    const rows = await listChats()
    if (ticket !== loading) return
    // Don't swap another tab's contents into an open conversation. A write
    // against its previous version will fork if the two tabs have diverged.
    if (revision !== start) return
    unavailable = false
    const keep = threads.filter((t) => t === current || t.job || t.saving || t.removing || t.temporary)
    const ids = new Set(keep.map((t) => t.chat.id))
    threads = [...keep, ...rows.filter((row) => !ids.has(row.id)).map((chat) => ({ chat, saved: chat }))]
  } catch {
    if (ticket !== loading) return
    unavailable = true
  }
  if (!ready) {
    ready = true
    let id: string | null = null
    try {
      id = sessionStorage.getItem(pointer)
    } catch {}
    select(threads.find((t) => t.chat.id === id))
  } else changed()
}

async function save(t: Thread) {
  if (t.saving || t.removing) return
  t.saving = true
  changed()
  try {
    while (t.saved !== t.chat) {
      const next = t.chat
      if (await writeChat(next, t.saved)) {
        t.saved = next
        t.temporary = false
      } else if (t.saved) {
        t.chat = { ...t.chat, id: crypto.randomUUID() }
        t.saved = undefined
        t.conflict = true
        if (t === current) remember()
      } else throw Error('Could not create chat.')
    }
  } catch {
    t.temporary = true
  } finally {
    t.saving = false
    changed()
  }
}
function update(t: Thread, patch: Partial<Pick<Chat, 'draft' | 'turns' | 'documents' | 'file' | 'source'>>) {
  t.chat = { ...t.chat, ...patch, updated: Math.max(Date.now(), t.chat.updated + 1) }
  t.error = ''
  if (t.saving) changed()
  else void save(t)
}
async function remove(t: Thread) {
  if (t.saving || t.job || t.removing) return
  t.removing = true
  changed()
  try {
    if (t.saved && !(await deleteChat(t.saved))) {
      t.error = 'This chat changed in another window. Open a new chat and refresh the list before deleting.'
      return
    }
    threads = threads.filter((thread) => thread !== t)
    if (current === t) select()
  } catch {
    t.error = 'Could not delete this chat. Try again.'
  } finally {
    t.removing = false
    changed()
  }
}
async function send(t: Thread, account?: string) {
  const { draft: prompt, turns, source } = t.chat
  if (t.job || t.removing || !prompt.trim() || prompt.length > 4000) return
  const job = new AbortController()
  t.job = job
  t.error = ''
  changed()
  try {
    const body = chatRequest(t.chat, account)
    const { result: reply } = await deskRequest('/routine-assist', body, job.signal)
    if (job.signal.aborted) return
    if (!reply?.text || typeof reply.text !== 'string' || !Array.isArray(reply.fields))
      throw Error('No readable response. Please try again.')
    // Keep the sent snapshot for inspection locally. chatRequest projects
    // only prompt and reply from earlier turns, even after a reload.
    const exchange = source ? { prompt, reply, source } : { prompt, reply }
    update(t, { draft: '', source: undefined, turns: [...turns, exchange] })
  } catch (error) {
    if (!job.signal.aborted) t.error = error instanceof Error ? error.message : 'Could not reach Relay.'
  } finally {
    t.job = undefined
    changed()
  }
}

export function useChatBook() {
  useSyncExternalStore(subscribe, () => revision)
  useEffect(() => {
    void refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  const thread = current
  const snapshot = thread?.chat
  return {
    current,
    unavailable,
    refresh,
    select,
    remove,
    send,
    save,
    attach: (source?: ChatSource) => {
      if (
        !thread ||
        current !== thread ||
        thread.job ||
        thread.removing ||
        thread.chat.source !== snapshot?.source ||
        (source && !validChatSource(source.text))
      )
        return false
      update(thread, { source })
      return true
    },
    openFile: (name: string, text: string) => {
      const next = blank()
      threads.unshift(next)
      select(next)
      update(next, { file: { name, text, original: text } })
    },
    editDocument: (turn: number | 'file', text: string, reason?: DraftVersion['reason']) => {
      if (!thread || current !== thread || thread.removing || !snapshot) return false
      const original = turn === 'file' ? snapshot.file?.original : snapshot.turns[turn]?.reply.text
      const getDocument = (chat: Chat) =>
        turn === 'file' ? chat.file : chat.documents?.find((d) => d.turn === turn)
      const old = getDocument(snapshot)
      // A preview belongs to this exact document. A new chat response or a
      // conflict fork may arrive in the meantime without changing that document.
      if (
        original === undefined ||
        getDocument(thread.chat) !== old ||
        (turn !== 'file' && thread.chat.turns[turn] !== snapshot.turns[turn])
      )
        return false
      let versions = old?.versions
      if (reason) {
        const before = old?.text ?? original
        if (before.length > 100000 || text.length > 100000) return false
        const updated = Math.max(Date.now(), versions?.[0]?.updated ?? 0)
        const version = { text: before, updated, reason }
        versions = [version, ...(versions ?? [])].slice(0, 10)
      }
      const next = versions ? { text, versions } : { text }
      if (turn === 'file') {
        if (!snapshot.file) return false
        update(thread, { file: { ...snapshot.file, ...next } })
      } else {
        const documents = (thread.chat.documents ?? []).filter((d) => d.turn !== turn)
        documents.push({ turn, ...next })
        update(thread, { documents })
      }
      return true
    },
    type: (draft: string) => {
      if (current && !current.job && !current.removing) update(current, { draft })
    },
    chats: threads.filter((t) => t.chat.updated).sort((a, b) => b.chat.updated - a.chat.updated),
  }
}
