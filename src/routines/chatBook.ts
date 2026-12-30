import type { MessageMemory } from '../memory/useMessageMemory'
import { completed } from '../memory/completed'
import { protectWork } from '../protectWork'
import { useEffect, useSyncExternalStore } from 'react'
import { chatRequest, validChatSource } from './chatRequest'
import { deskRequest } from '../desks/data'
import {
  deleteChat,
  listChats,
  loadChat,
  writeChat,
  type Chat,
  type ChatSource,
  type DraftVersion,
  type RevisionDraft,
} from './chatStore'

// Keep requests and writes attached to their conversation while a different
// thread or workspace is on screen. Tab storage holds only a chat ID and editor location.
type Thread = {
  chat: Chat
  editor?: number | 'file'
  saved?: Chat
  newer?: Thread
  saving?: boolean
  removing?: boolean
  job?: AbortController
  ownsSend?: boolean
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
const protect = protectWork()
function changed() {
  protect(threads.some((t) => t.saving || t.temporary || t.removing))
  revision++
  for (const notify of listeners) notify()
}
function remember() {
  try {
    if (current) {
      // A bare ID opens the file by default, including in older sessions.
      const suffix =
        typeof current.editor === 'number'
          ? ':' + current.editor
          : current.chat.file && current.editor === undefined
            ? ':message'
            : ''
      sessionStorage.setItem(pointer, current.chat.id + suffix)
    } else sessionStorage.removeItem(pointer)
  } catch {}
}
function select(thread?: Thread, turn?: number | 'message') {
  if (thread?.removing) return
  // Search can select the saved revision while its predecessor is still in
  // the editor. Never keep both under the same ID after leaving the old one.
  if (current?.newer && current !== thread) {
    const replacement = current.newer
    threads = threads.map((t) => (t === current ? replacement : t))
  }
  threads = threads.filter((t) => t.chat.updated || t === thread)
  current = thread ?? blank()
  current.editor = turn === 'message' ? undefined : (turn ?? (current.chat.file ? 'file' : undefined))
  if (!thread) threads.unshift(current)
  remember()
  changed()
  return current
}

// Freeze the fallback edit dates before another part of an older chat changes.
// Keep the unmodified database row for exact comparisons on the first write.
function restored(saved: Chat): Thread {
  const chat = { ...saved }
  const edited = Math.min(saved.updated, 8.64e15)
  if (chat.file && chat.file.edited === undefined) chat.file = { ...chat.file, edited }
  if (chat.documents)
    chat.documents = chat.documents.map((doc) => (doc.edited === undefined ? { ...doc, edited } : doc))
  if ((chat.draft || chat.source) && chat.messageUpdated === undefined) chat.messageUpdated = edited
  return { chat, saved }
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
    if (current?.saved && !current.job && !current.saving && !current.removing && !current.temporary) {
      const latest = rows.find((row) => row.id === current?.chat.id)
      // Revisions strictly increase on each successful write. Keep the open
      // text and its original write baseline until an explicit selection.
      current.newer = latest && latest.updated > current.saved.updated ? restored(latest) : undefined
    }
    const keep = threads.filter((t) => t === current || t.job || t.saving || t.removing || t.temporary)
    const ids = new Set(keep.map((t) => t.chat.id))
    // Opening Drafts also refreshes background chats. Keep a failed send's
    // explanation in this window only, and only for the unchanged message.
    const failures = new Map(threads.filter((t) => t.error).map((t) => [t.chat.id, t]))
    for (const row of rows) {
      if (ids.has(row.id)) continue
      const thread = restored(row)
      const previous = failures.get(row.id)
      if (previous?.saved?.updated === row.updated) thread.error = previous.error
      keep.push(thread)
    }
    threads = keep
  } catch {
    if (ticket !== loading) return
    unavailable = true
  }
  if (!ready) {
    ready = true
    let location: string[] = []
    try {
      location = sessionStorage.getItem(pointer)?.split(':') ?? []
    } catch {}
    const thread = threads.find((t) => t.chat.id === location[0])
    const doc = thread?.chat.documents?.find((d) => String(d.turn) === location[1])
    select(thread, thread?.chat.file && location[1] === 'message' ? 'message' : doc?.turn)
  } else changed()
}

// An in-flight message is also its recovery copy after an interrupted send.
// Peer edits fork through the usual revision conflict path. A web lock is
// released even if the sending window disappears before a reply arrives.
const sendLock = (t: Thread) => 'relay:chat-send:' + t.chat.id
function whileIdle(t: Thread, write: () => Promise<boolean>) {
  if (!navigator.locks || !t.saved || t.ownsSend) return write()
  return navigator.locks.request(sendLock(t), { mode: 'shared', ifAvailable: true }, (lock) =>
    lock ? write() : undefined,
  )
}

function finishSaving(t: Thread, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    function finish() {
      unsubscribe()
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const unsubscribe = subscribe(() => {
      if (!t.saving) finish()
    })
    signal.addEventListener('abort', finish, { once: true })
  })
}

async function save(t: Thread) {
  if (t.saving || t.removing) return
  t.saving = true
  changed()
  try {
    while (t.saved !== t.chat) {
      const next = t.chat
      if (await whileIdle(t, () => writeChat(next, t.saved))) {
        const prior = t.saved
        t.saved = next
        if (
          prior &&
          ((next.file?.versions?.[0]?.reason === 'revision' &&
            next.file.versions[0] !== prior.file?.versions?.[0]) ||
            next.documents?.some(
              (doc) =>
                doc.versions?.[0]?.reason === 'revision' &&
                doc.versions[0] !== prior.documents?.find((p) => p.turn === doc.turn)?.versions?.[0],
            ))
        )
          void completed('today', 'today', next.updated, ['compare', 'review', 'revise', 'save'])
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
function update(
  t: Thread,
  patch: Partial<Pick<Chat, 'draft' | 'turns' | 'documents' | 'file' | 'source'>>,
  updated = Math.max(Date.now(), t.chat.updated + 1),
) {
  const chat = { ...t.chat, ...patch, updated }
  const edited = Math.min(updated, 8.64e15)
  if ('draft' in patch || 'source' in patch)
    chat.messageUpdated = chat.draft || chat.source ? edited : undefined
  if (patch.file) chat.file = { ...patch.file, edited }
  t.chat = chat
  t.newer = undefined
  t.error = ''
  if (t.saving) changed()
  else void save(t)
}
async function remove(t: Thread) {
  if (t.saving || t.job || t.removing) return
  t.removing = true
  t.newer = undefined
  changed()
  try {
    const saved = t.saved
    if (saved) {
      const removed = await whileIdle(t, () => deleteChat(saved))
      if (!removed) {
        t.error =
          removed === undefined
            ? 'This chat is waiting for a reply in another window. Wait for it to finish before deleting.'
            : 'This chat changed in another window. Open a new chat and refresh the list before deleting.'
        return
      }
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
async function send(t: Thread, account?: string, memory?: MessageMemory) {
  const { draft: prompt, turns, source } = t.chat
  if (t.job || t.removing || !prompt.trim() || prompt.length > 4000) return
  const job = new AbortController()
  t.job = job
  t.newer = undefined
  t.error = ''
  changed()
  try {
    const body = chatRequest(t.chat, account)
    async function request() {
      if (job.signal.aborted) return
      t.ownsSend = true
      // A window may still show a prompt that another window already sent.
      // Verify its saved revision after acquiring the lock, even without a focus event.
      const saved = t.saved
      if (saved) {
        const latest = await loadChat(saved.id)
        if (job.signal.aborted) return
        if (!latest)
          throw Error('Another window deleted this chat. Edit the message to keep a separate copy.')
        if (latest.updated !== saved.updated) {
          t.newer = restored(latest)
          throw Error('Message not sent. Open the latest version to check what changed.')
        }
      }
      const { result: reply } = await deskRequest(
        '/routine-assist',
        memory ? { ...body, memory } : body,
        job.signal,
        'today',
      )
      if (job.signal.aborted) return
      if (!reply?.text || typeof reply.text !== 'string' || !Array.isArray(reply.fields))
        throw Error('No readable response. Please try again.')
      // Keep the sent snapshot for inspection locally. chatRequest projects
      // only prompt and reply from earlier turns, even after a reload.
      const exchange = source ? { prompt, reply, source } : { prompt, reply }
      t.job = undefined
      update(t, { draft: '', source: undefined, turns: [...turns, exchange] })
      // Keep the lock until the next window can read the completed exchange.
      if (t.saving) await finishSaving(t, job.signal)
    }
    // The last keystroke can still be committing, or forking to a new ID.
    if (t.saving) await finishSaving(t, job.signal)
    if (job.signal.aborted) return
    if (!navigator.locks) return await request()
    await navigator.locks.request(sendLock(t), { ifAvailable: true }, (lock) => {
      if (!lock) throw Error('This chat is busy in another window. Review it before sending again.')
      return request()
    })
  } catch (error) {
    if (!job.signal.aborted) t.error = error instanceof Error ? error.message : 'Could not reach Relay.'
  } finally {
    t.ownsSend = false
    if (t.job === job) t.job = undefined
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
  // A review holds one editor callback while it saves instructions, then a
  // suggestion. Advance its baseline only for writes from that same callback.
  let editorBase = snapshot
  return {
    current,
    unavailable,
    refresh,
    select,
    remove,
    send,
    save,
    showEditor: (turn?: number | 'file') => {
      if (!thread || thread !== current) return
      thread.editor = turn
      remember()
      changed()
    },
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
      next.editor = 'file'
      update(next, { file: { name, text, original: text } })
    },
    editDocument: (
      turn: number | 'file',
      text: string,
      reason?: DraftVersion['reason'],
      pending?: RevisionDraft | null,
    ) => {
      const snapshot = editorBase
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
      let review = old?.review
      if (pending !== undefined) review = pending ?? undefined
      else if (reason === 'revision') review = undefined
      else if (review && text !== old?.text) review = { ...review, start: null }
      const next = { text, ...(versions && { versions }), review }
      if (turn === 'file') {
        if (!snapshot.file) return false
        update(thread, { file: { ...snapshot.file, ...next } })
      } else {
        const documents = (thread.chat.documents ?? []).filter((d) => d.turn !== turn)
        const updated = Math.max(Date.now(), thread.chat.updated + 1)
        documents.push({ turn, ...next, edited: Math.min(updated, 8.64e15) })
        update(thread, { documents }, updated)
      }
      editorBase = thread.chat
      return true
    },
    type: (draft: string) => {
      if (current && !current.job && !current.removing) update(current, { draft })
    },
    chats: threads.filter((t) => t.chat.updated).sort((a, b) => b.chat.updated - a.chat.updated),
  }
}
