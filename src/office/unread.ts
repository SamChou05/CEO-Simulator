import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import type { Project, Worker } from '../types'

// One cursor per project/thread. Keep IDs and completion times only. A cursor
// survives the 200-event snapshot window without retaining any conversation.
type Cursor = { ref: string; at: number; unread: boolean }
const prefix = 'relay:reply:v1:'
const key = (p: Project, w: Worker) => prefix + JSON.stringify([p.id, w.id])
const temporary = new Map<string, Cursor>()
const listeners = new Set<() => void>()
let revision = 0

function change() {
  revision++
  listeners.forEach((refresh) => refresh())
}
function storage(e: StorageEvent) {
  if (!e.key || e.key.startsWith(prefix)) change()
}
function subscribe(refresh: () => void) {
  if (!listeners.size) window.addEventListener('storage', storage)
  listeners.add(refresh)
  return () => {
    listeners.delete(refresh)
    if (!listeners.size) window.removeEventListener('storage', storage)
  }
}
function load(id: string): Cursor | undefined {
  if (temporary.has(id)) return temporary.get(id)
  try {
    const saved = JSON.parse(localStorage.getItem(id) || 'null')
    if (typeof saved?.ref === 'string' && Number.isFinite(saved.at) && typeof saved.unread === 'boolean')
      return saved
  } catch {
    // First visit, unavailable storage or a malformed record. Start quietly.
  }
}

function observe(p: Project, w: Worker, reading: boolean) {
  const id = key(p, w)
  const prior = load(id)
  // A stream delta already has a chat ID. Only item/completed also has a
  // matching reply event. Other reply events can point at peer messages.
  const agentReply = (ref: string) => {
    for (let i = w.chat.length - 1; i >= 0; i--) {
      const c = w.chat[i]
      if (c.id === ref) return c.role === 'agent' && !!c.text.trim()
    }
    return false
  }
  const latest = p.events.find((e) => e.kind === 'reply' && e.worker === w.id && e.ref && agentReply(e.ref))
  let next: Cursor
  if (!prior) {
    next = { ref: latest?.ref || '', at: latest?.at ?? p.events[0]?.at ?? 0, unread: false }
  } else if (
    latest?.ref &&
    latest.ref !== prior.ref &&
    (latest.at > prior.at ||
      // Events are newest first. A stale tab can't roll back a same-ms pair.
      (latest.at === prior.at &&
        (!prior.ref || p.events.some((e) => e.worker === w.id && e.kind === 'reply' && e.ref === prior.ref))))
  ) {
    next = { ref: latest.ref, at: latest.at, unread: !reading }
  } else if (
    reading &&
    prior.unread &&
    (latest?.ref === prior.ref || ((p.events.at(-1)?.at ?? 0) > prior.at && agentReply(prior.ref)))
  ) {
    next = { ...prior, unread: false }
  } else return false
  try {
    localStorage.setItem(id, JSON.stringify(next))
    temporary.delete(id)
  } catch {
    temporary.set(id, next)
  }
  return next.unread || !!prior?.unread
}

/** Track every project, even while its threads are filtered out or offscreen. */
export function useReplyTracking(projects: readonly Project[]) {
  useLayoutEffect(() => {
    let changed = false
    for (const p of projects) {
      for (const w of p.workers) {
        if (observe(p, w, false)) changed = true
      }
    }
    if (changed) change()
  }, [projects])
}

/** Only call when the user can see the latest chat in this exact snapshot. */
export function markRepliesRead(p: Project, w: Worker) {
  if (observe(p, w, true)) change()
}

export function useUnreadReplies(p?: Project): ReadonlySet<string> {
  const stamp = useSyncExternalStore(subscribe, () => revision)
  return useMemo(
    () => new Set(p?.workers.filter((w) => load(key(p, w))?.unread).map((w) => w.id)),
    [p, stamp],
  )
}

// The sidebar spans many repositories. Subscribe once, including when the
// newest unread replaces another unread reply on the same thread.
export function useReplyUpdates() {
  useSyncExternalStore(subscribe, () => revision)
}

export function unreadAt(p: Project, w: Worker) {
  const cursor = load(key(p, w))
  return cursor?.unread ? cursor.at : undefined
}
