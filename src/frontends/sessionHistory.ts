import { useEffect, useState } from 'react'
import type { Frontend } from './protocol'
import { listSessions, putSession, removeSession, type AppSession } from './sessionStore'

// Each renderer owns a different record, even when it began as a recovered copy.
// Keep failed writes accessible across workspace switches in this tab.
const temporary = new Map<string, Map<string, AppSession>>()
const changes = new EventTarget()
let channel: BroadcastChannel | undefined
try {
  channel = new BroadcastChannel('relay:app-sessions:v1')
  channel.onmessage = ({ data }) => {
    if (typeof data === 'string') changes.dispatchEvent(new Event(data))
  }
} catch {
  // Window focus and opening the dialog also refresh the list.
}

function refresh(space: string, item?: AppSession) {
  changes.dispatchEvent(new CustomEvent(space, { detail: item }))
  channel?.postMessage(space)
}

export function sameSession(a: AppSession, b: AppSession) {
  return (
    a.id === b.id &&
    a.updated === b.updated &&
    a.signature === b.signature &&
    a.checkpoint === b.checkpoint &&
    a.reviewed === b.reviewed &&
    a.app === b.app
  )
}

export async function readHistory(space: string) {
  let unavailable = false
  const saved = await listSessions(space).catch(() => {
    unavailable = true
    return []
  })
  const fallback = temporary.get(space)
  const copies = saved.filter((s) => !fallback?.has(s.id))
  if (fallback) copies.push(...fallback.values())
  copies.sort((a, b) => b.updated - a.updated)
  return { copies, unavailable, temporary: !!fallback?.size }
}

export function useSessionHistory(space: string, open: boolean) {
  const [history, setHistory] = useState<Awaited<ReturnType<typeof readHistory>>>({
    copies: [],
    unavailable: false,
    temporary: false,
  })
  useEffect(() => {
    let active = true,
      reading = false,
      again = false
    async function load(event?: Event) {
      // During typing, update only the one changed copy in this window. Never
      // broadcast user data. Other windows fetch their own committed view.
      if (!reading && event instanceof CustomEvent && event.detail) {
        const item = event.detail as AppSession
        setHistory((old) => ({
          ...old,
          temporary: !!temporary.get(space)?.size,
          copies: [item, ...old.copies.filter((s) => s.id !== item.id)].sort((a, b) => b.updated - a.updated),
        }))
        return
      }
      if (reading) {
        again = true
        return
      }
      reading = true
      do {
        again = false
        const next = await readHistory(space)
        if (active) setHistory(next)
      } while (active && again)
      reading = false
    }
    changes.addEventListener(space, load)
    window.addEventListener('focus', load)
    void load()
    return () => {
      active = false
      changes.removeEventListener(space, load)
      window.removeEventListener('focus', load)
    }
  }, [space, open])
  return history
}

export async function discardSession(space: string, item: AppSession) {
  const fallback = temporary.get(space)
  const current = fallback?.get(item.id)
  if (current) {
    if (!sameSession(current, item)) return false
    // Never remove unseen data. An older durable copy becomes visible again.
    fallback?.delete(item.id)
    updateWarning()
  } else if (!(await removeSession(space, item))) return false
  refresh(space)
  return true
}

let pending = 0
function warn(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = true
}

function updateWarning() {
  if (pending || [...temporary.values()].some((v) => v.size)) window.addEventListener('beforeunload', warn)
  else window.removeEventListener('beforeunload', warn)
}

// A reviewed copy is a one-time consent for this data only. Never reuse
// the automatic recorder's ID, retry silently, or report a memory copy as saved.
export async function saveReviewedSession(space: string, app: Frontend, checkpoint: string) {
  pending++
  updateWarning()
  try {
    const item: AppSession = {
      id: crypto.randomUUID(),
      signature: JSON.stringify(app),
      app: app.name,
      reviewed: true,
      checkpoint,
      updated: Date.now(),
    }
    if (!(await putSession(space, item))) return false
    refresh(space, item)
    return true
  } catch {
    return false
  } finally {
    pending--
    updateWarning()
  }
}

export function sessionRecorder(space: string, app: Frontend, seed?: string) {
  const id = crypto.randomUUID()
  const signature = JSON.stringify(app)
  let last = seed
  let updated = 0
  let started = seed !== undefined
  let chain = Promise.resolve()
  function capture(checkpoint: string | undefined, button: boolean) {
    if (!started && !button) {
      last = checkpoint
      return
    }
    if (!checkpoint || checkpoint === last) return
    started = true
    last = checkpoint
    updated = Math.max(Date.now(), updated + 1)
    const item = { id, signature, app: app.name, checkpoint, updated }
    pending++
    updateWarning()
    chain = chain
      .then(async () => {
        const ok = await putSession(space, item).catch(() => false)
        if (!ok) {
          if (!temporary.has(space)) temporary.set(space, new Map())
          temporary.get(space)!.set(id, item)
        } else temporary.get(space)?.delete(id)
        refresh(space, item)
      })
      .finally(() => {
        pending--
        updateWarning()
      })
  }
  return capture
}
