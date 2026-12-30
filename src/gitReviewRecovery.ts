import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { replyDigest } from './digest'
import { unsafeFeedback } from './details/reviewRecovery'
import type { Note } from './gitReviewDraft'
import { draftTransactions } from './linked/draftTransactions'
import { protectWork } from './protectWork'

type Entry = Omit<Note, 'text'> & { line: string; editing: boolean }
type Copy = { id: string; slot: string; version: string; updated: number; entries: Entry[] }
type ReadLine = (anchor: Omit<Note, 'text'>) => Promise<string | undefined>
type Status = 'ready' | 'failed' | 'private'
const transact = draftTransactions('gitReviews')
const lockName = (id: string) => 'relay:git-review:' + id
const books = new Map<string, Book>()

// The absolute checkout path and source text stay out of the
// restart copy. Re-read the line locally only on an explicit Restore.
export function draftId({ id, scope, path, previousPath, side, number, text }: Note) {
  return JSON.stringify([id, scope, path, previousPath, side, number, text])
}

function valid(n: Omit<Note, 'text'>) {
  return (
    typeof n?.id === 'string' &&
    typeof n.scope === 'string' &&
    Number.isSafeInteger(n.number) &&
    n.number > 0 &&
    (n.side === 'base' || n.side === 'current') &&
    (n.previousPath == null || typeof n.previousPath === 'string') &&
    typeof n.path === 'string' &&
    typeof n.comment === 'string'
  )
}
function eligible(n: Omit<Note, 'text'>) {
  return valid(n) && ![n.path, n.previousPath || '', n.comment, n.scope].some(unsafeFeedback)
}

function claim(id: string) {
  return new Promise<() => void>((resolve, reject) => {
    navigator.locks
      .request(lockName(id), { ifAvailable: true }, (lock) => {
        if (!lock) throw Error('Review already open')
        return new Promise<void>((release) => resolve(release))
      })
      .catch(reject)
  })
}

function readTab(key: string) {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || 'null')
    if (
      typeof value?.id === 'string' &&
      [value.notes, value.pending].every(
        (list) => Array.isArray(list) && list.every((n) => valid(n) && typeof n.text === 'string'),
      )
    )
      return value as { id: string; notes: Note[]; pending: Note[] }
  } catch {}
}

// One independent owner per window, even if two windows review identical
// changes. Keep the owner through panel changes and asynchronous receipts.
class Book {
  notes: Note[]
  pending: Map<string, Note>
  copies: Copy[] = []
  status: Status = 'ready'
  busy = false
  error = ''
  generation = 0
  private id: string
  private release?: () => void
  private protect = protectWork()
  private serial = 0
  private writing = false
  private listeners = new Set<() => void>()
  private version = 0
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }
  snapshot = () => this.version
  private notify() {
    this.version++
    for (const fn of this.listeners) fn()
  }
  constructor(
    private key: string,
    private durable: boolean,
  ) {
    const tab = readTab(key)
    this.id = tab?.id ?? crypto.randomUUID()
    this.notes = tab?.notes ?? []
    this.pending = new Map(tab?.pending.map((n) => [draftId(n), n]))
  }
  private bridge() {
    try {
      if (this.notes.length || this.pending.size)
        sessionStorage.setItem(
          this.key,
          JSON.stringify({ id: this.id, notes: this.notes, pending: [...this.pending.values()] }),
        )
      else sessionStorage.removeItem(this.key)
      return true
    } catch {
      return false
    }
  }
  save = (render = true) => {
    this.serial++
    this.error = ''
    const bridged = this.bridge()
    if (!this.durable) {
      this.status = bridged ? 'ready' : 'failed'
    } else {
      this.protect(true)
      if (!this.writing) void this.flush()
    }
    if (render) this.notify()
  }
  private async flush() {
    this.writing = true
    try {
      if (!this.release) {
        try {
          this.release = await claim(this.id)
        } catch {
          // A duplicated tab may inherit a session token. Fork its edits.
          this.id = crypto.randomUUID()
          this.release = await claim(this.id)
          this.bridge()
        }
      }
      const slot = await replyDigest(this.key)
      for (;;) {
        const serial = this.serial
        const all = [
          ...this.notes.map((note) => ({ ...note, editing: false })),
          ...[...this.pending.values()].map((note) => ({ ...note, editing: true })),
        ]
        const entries = await Promise.all(
          all.filter(eligible).map(async ({ text, ...n }) => ({
            ...n,
            line: await replyDigest(text),
          })),
        )
        if (serial !== this.serial) continue
        const row: Copy = { id: this.id, slot, entries, version: crypto.randomUUID(), updated: Date.now() }
        await transact('readwrite', (table) => {
          if (entries.length) table.put(row, [slot, row.id])
          else table.delete([slot, row.id])
        })
        if (serial !== this.serial) continue
        const limited = entries.length !== all.length
        const status = limited ? 'private' : 'ready'
        this.protect(limited)
        if (this.status !== status) {
          this.status = status
          this.notify()
        }
        break
      }
    } catch {
      this.status = 'failed'
      this.notify()
    } finally {
      this.writing = false
    }
  }
  scan = async () => {
    if (!this.durable || this.busy) return
    if (!this.release && !this.writing && (this.notes.length || this.pending.size)) this.save(false)
    const serial = this.serial
    try {
      const slot = await replyDigest(this.key)
      let request!: IDBRequest<Copy[]>
      await transact('readonly', (table) => {
        // Never load feedback belonging to other projects or checkouts.
        request = table.getAll(IDBKeyRange.bound([slot], [slot, []]))
      })
      const held = new Set((await navigator.locks.query()).held?.map((l) => l.name))
      if (this.busy || serial !== this.serial) return
      this.copies = request.result
        .filter(
          (row) =>
            row?.slot === slot &&
            row.id !== this.id &&
            typeof row.id === 'string' &&
            typeof row.version === 'string' &&
            !held.has(lockName(row.id)) &&
            Number.isSafeInteger(row.updated) &&
            Array.isArray(row.entries) &&
            row.entries.length &&
            row.entries.every(
              (n) => eligible(n) && typeof n.line === 'string' && typeof n.editing === 'boolean',
            ),
        )
        .sort((a, b) => b.updated - a.updated)
      this.error = ''
    } catch {
      this.error = 'Could not check for saved reviews.'
    }
    this.notify()
  }
  async open(copy: Copy, read?: ReadLine) {
    if (this.busy || this.writing || this.notes.length || this.pending.size) return
    const serial = this.serial
    this.busy = true
    this.error = ''
    this.notify()
    let release
    try {
      release = await claim(copy.id)
      let current = false
      await transact(read ? 'readonly' : 'readwrite', (table) => {
        const key = [copy.slot, copy.id]
        const request = table.get(key)
        request.onsuccess = () => {
          const row = request.result
          current = row?.slot === copy.slot && row.version === copy.version
          if (current && !read) table.delete(key)
        }
      })
      if (!current) throw Error()
      if (read) {
        const notes: Note[] = []
        const pending = new Map<string, Note>()
        for (const { line, editing, ...entry } of copy.entries) {
          const text = await read(entry)
          if (text === undefined || (await replyDigest(text)) !== line) {
            // Keep both the collected wording and any unfinished rewrite.
            // Neither belongs on the replacement line or in a new task.
            const note = { ...entry, id: crypto.randomUUID(), text: '' }
            pending.set(draftId(note), note)
          } else {
            const note = { ...entry, text }
            if (editing) pending.set(draftId(note), note)
            else notes.push(note)
          }
        }
        if (serial !== this.serial) throw Error()
        this.release?.()
        this.release = release
        release = undefined
        this.id = copy.id
        this.notes = notes
        this.pending = pending
        this.generation++
        this.bridge()
      }
      this.copies = this.copies.filter((row) => row.id !== copy.id)
    } catch {
      this.error = read
        ? 'Could not reopen this review. Refresh to check for changes or another open window.'
        : 'Could not discard this review. It may be open in another window.'
    } finally {
      release?.()
      this.busy = false
      this.notify()
    }
  }
}

export function useGitBook(key: string, durable: boolean) {
  const book = useMemo(() => {
    const existing = books.get(key)
    if (existing) return existing
    const created = new Book(key, durable)
    books.set(key, created)
    return created
  }, [key, durable])
  useSyncExternalStore(book.subscribe, book.snapshot)
  useEffect(() => {
    void book.scan()
    window.addEventListener('focus', book.scan)
    return () => window.removeEventListener('focus', book.scan)
  }, [book])
  return book
}
