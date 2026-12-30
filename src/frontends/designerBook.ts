import { useEffect, useSyncExternalStore } from 'react'
import { protectWork } from '../protectWork'
import {
  isDesignerRequest,
  listCopies,
  writeCopy,
  deleteCopy,
  readCopy,
  type DesignerCopy,
} from './designerStore'

type Kind = DesignerCopy['kind']
type Slot = {
  kind: Kind
  key: string
  text: string
  version: number
  paused?: boolean
  saved?: DesignerCopy
  saving?: Promise<void>
  failed?: boolean
  migrate?: boolean
  forked?: boolean
}
const keys = {
  full: 'relay:frontend-prompt:',
  tools: 'relay:builder-prompt:',
  routine: 'relay:reshape:',
  design: 'relay:frontend-design-draft:v1:',
  layout: 'relay:layout-draft:v1:',
  proposal: 'relay:routine-proposal:v1:',
}

// The tab owns the open editor. IndexedDB holds independently resumable copies.
// Remember the exact baseline for an interrupted write, even on a tab reload.
function restore(scope: string, kind: Kind): Slot {
  const key = keys[kind] + scope
  const slot: Slot = { kind, key, text: '', version: 0 }
  try {
    const raw = sessionStorage.getItem(key)
    if (raw) {
      const text = isDesignerRequest(kind) ? JSON.parse(raw) : raw
      if (typeof text === 'string' && (!isDesignerRequest(kind) || text.length <= 4000)) slot.text = text
    }
    slot.paused = !!slot.text
    slot.migrate = !!slot.text
    const link = JSON.parse(sessionStorage.getItem(key + ':copy') ?? 'null')
    if (link?.pending) {
      const saved = readCopy(link.saved)
      if (saved?.kind === kind && saved.scope === scope) slot.saved = saved
      slot.migrate = !!slot.text || !!slot.saved
    } else if (link && slot.text) {
      slot.saved = readCopy({ id: link.id, updated: link.updated, scope, kind, text: slot.text })
      slot.migrate = !slot.saved
    }
  } catch {}
  return slot
}

function remember(slot: Slot) {
  try {
    const { key, text, saved } = slot
    if (slot.saving || slot.failed)
      sessionStorage.setItem(key + ':copy', JSON.stringify({ pending: true, saved }))
    else if (saved)
      sessionStorage.setItem(key + ':copy', JSON.stringify({ id: saved.id, updated: saved.updated }))
    else sessionStorage.removeItem(key + ':copy')
    if (text) sessionStorage.setItem(key, isDesignerRequest(slot.kind) ? JSON.stringify(text) : text)
    else sessionStorage.removeItem(key)
  } catch {}
}

const books = new Map<string, DesignerBook>()
let channel: BroadcastChannel | undefined
try {
  channel = new BroadcastChannel('relay:designer')
  channel.onmessage = ({ data }) => books.get(data)?.refresh()
} catch {}

class DesignerBook {
  private listeners = new Set<() => void>()
  private revision = 0
  private ticket = 0
  private protect = protectWork()
  private loaded = false
  private slots = new Map<Kind, Slot>()
  copies: DesignerCopy[] = []
  unavailable = false
  constructor(readonly scope: string) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  version = () => this.revision
  slot(kind: Kind) {
    let slot = this.slots.get(kind)
    if (!slot) {
      slot = restore(this.scope, kind)
      this.slots.set(kind, slot)
    }
    return slot
  }
  get editors() {
    return Array.from(this.slots.values())
  }
  private notify(slot?: Slot) {
    if (slot) remember(slot)
    this.protect(this.editors.some((s) => s.saving || s.failed))
    this.revision++
    for (const notify of this.listeners) notify()
  }
  refresh = async () => {
    if (this.scope === 'coding') return
    const ticket = ++this.ticket
    try {
      const rows = await listCopies(this.scope)
      if (ticket !== this.ticket) return
      this.loaded = true
      this.copies = rows
      this.unavailable = false
    } catch {
      if (ticket !== this.ticket) return
      this.unavailable = true
    }
    this.notify()
  }
  stale(slot: Slot) {
    const { saved } = slot
    return !!(
      this.loaded &&
      saved &&
      !slot.saving &&
      !slot.failed &&
      !this.copies.some(
        (row) => row.id === saved.id && row.updated === saved.updated && row.text === saved.text,
      )
    )
  }
  keepSeparate(slot: Slot) {
    if (!this.stale(slot)) return
    slot.saved = undefined
    slot.forked = true
    void this.write(slot.kind, slot.text, slot.paused)
  }
  get canSetAsideProposal() {
    const slot = this.slot('proposal')
    return !!(
      this.loaded &&
      !this.unavailable &&
      !slot.saving &&
      !slot.failed &&
      !slot.migrate &&
      slot.saved?.text === slot.text &&
      !this.stale(slot)
    )
  }
  setAsideProposal() {
    if (!this.canSetAsideProposal) return false
    // Detach the editor without writing an empty draft over the saved copy.
    const slot = this.slot('proposal')
    slot.version++
    slot.saved = undefined
    slot.text = ''
    slot.paused = false
    slot.forked = false
    this.notify(slot)
    return true
  }
  open(row: DesignerCopy) {
    const slot = this.slot(row.kind)
    if (
      row.scope !== this.scope ||
      !this.copies.includes(row) ||
      slot.saving ||
      slot.failed ||
      slot.migrate ||
      this.stale(slot)
    )
      return false
    if (!isDesignerRequest(row.kind) && slot.text) return false
    slot.version++
    slot.saved = row
    slot.text = row.text
    slot.paused = true
    slot.forked = false
    this.notify(slot)
    return true
  }
  // A shortcut opens a new request. Leave an existing saved draft available
  // in the list, and never replace a draft while its save is unresolved.
  seed(kind: 'tools' | 'full', text: string) {
    const slot = this.slot(kind)
    if (!text || text === slot.text) return
    if (slot.text && (!slot.saved || slot.saving || slot.failed || slot.migrate || this.stale(slot))) return
    slot.saved = undefined
    slot.forked = false
    void this.write(kind, text)
  }
  write(kind: Kind, text: string, paused = false) {
    const slot = this.slot(kind)
    slot.version++
    slot.text = text
    slot.paused = paused
    if (this.scope === 'coding') {
      this.notify(slot)
      return
    }
    slot.migrate = false
    slot.saving ??= Promise.resolve().then(() => this.flush(slot))
    this.notify(slot)
    return slot.saving
  }
  private async flush(slot: Slot) {
    try {
      while ((slot.saved?.text ?? '') !== slot.text) {
        const prior = slot.saved
        if (!slot.text) {
          if (prior && (await deleteCopy(prior))) {
            this.ticket++
            this.copies = this.copies.filter((row) => row.id !== prior.id)
          } else void this.refresh()
          slot.saved = undefined
          slot.forked = false
          continue
        }
        const next = {
          scope: this.scope,
          kind: slot.kind,
          text: slot.text,
          id: prior?.id ?? crypto.randomUUID(),
          updated: Math.max(Date.now(), (prior?.updated ?? 0) + 1),
        }
        if (await writeCopy(next, prior)) {
          this.ticket++
          slot.saved = next
          this.copies = [next, ...this.copies.filter((row) => row.id !== next.id)]
        } else {
          if (!prior) throw Error('Could not save a new copy.')
          // A second window has changed or removed this exact version.
          slot.saved = undefined
          slot.forked = true
        }
      }
      slot.failed = false
      channel?.postMessage(this.scope)
    } catch {
      slot.failed = true
    } finally {
      slot.saving = undefined
      this.notify(slot)
      if (!this.loaded || slot.forked || this.unavailable) void this.refresh()
    }
  }
  async discard(row: DesignerCopy) {
    const slot = this.slot(row.kind)
    if (row.scope !== this.scope || slot.saved?.id === row.id) return false
    const removed = await deleteCopy(row)
    channel?.postMessage(this.scope)
    await this.refresh()
    return removed
  }
}

export function designerBook(scope: string) {
  let book = books.get(scope)
  if (!book) books.set(scope, (book = new DesignerBook(scope)))
  return book
}

export function useDesignerBook(scope: string) {
  const book = designerBook(scope)
  useSyncExternalStore(book.subscribe, book.version)
  return book
}

export function useDesignerSlot(scope: string, kind: Kind) {
  const book = designerBook(scope)
  const slot = book.slot(kind)
  useSyncExternalStore(book.subscribe, () => slot.version)
  useEffect(() => {
    if (slot.migrate) void book.write(kind, slot.text, slot.paused)
  }, [book, slot, kind])
  return slot
}

export function useDesignerRequest(scope: string, kind: 'full' | 'tools' | 'routine') {
  const slot = useDesignerSlot(scope, kind)
  const version = slot.version
  const write = (text: string) => designerBook(scope).write(kind, text)
  function clearSubmitted() {
    if (slot.version === version) void write('')
  }
  return [slot.text, write, clearSubmitted] as const
}

// Do this before retiring the Today setup. Lazy-loading the full editor can
// otherwise leave the description in neither place if the user quits.
export async function saveDesignerRequest(scope: string, text: string) {
  const book = designerBook(scope)
  const full = book.slot('full')
  if (full.text && full.text !== text) return false
  await book.write('full', text)
  return full.saved?.text === text && !full.failed
}
