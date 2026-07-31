import { useLayoutEffect, useRef, useState } from 'react'
import { validatePreviewUrl } from './url'

export function shortcutOrigin(input: string, relayHref = window.location.href) {
  // Validate before URL can discard credentials or normalize ambiguous hosts.
  const checked = validatePreviewUrl(input, relayHref)
  if ('url' in checked) return new URL(checked.url).origin + '/'
}

const unavailable = 'Shortcut storage unavailable. No changes were saved.'
const changed = 'Shortcut changed. Review the address and press Load again before saving.'
const listeners = new Set<() => void>()

function read(key: string) {
  try {
    return key ? localStorage.getItem(key) : null
  } catch {
    return undefined
  }
}

export function useShortcutStorage(key: string, candidate: string | undefined, loadRevision = 0) {
  const raw = read(key)
  const origin = candidate ? shortcutOrigin(candidate) : undefined
  const saved = raw && raw.length < 128 && shortcutOrigin(raw) === raw ? raw : undefined
  const invalid = raw != null && !saved

  // Bind a deliberate Load to the shortcut the user saw at that time.
  // An intervening change stays disqualifying even if its value is restored.
  const snapshot = { key, origin, loadRevision, raw, stale: false, failed: false }
  const [view, setView] = useState(snapshot)
  if (key === view.key && raw !== view.raw) setView({ ...snapshot, stale: true })
  else if (key !== view.key || loadRevision !== view.loadRevision) setView(snapshot)
  else if (origin !== view.origin) setView({ ...view, origin })

  const active = useRef<typeof view | null>(null)
  const [writing, setWriting] = useState<typeof view>()
  const pending = writing === view
  const canSave = !!key && !!origin && saved !== origin && raw !== undefined && !pending && !view.stale

  useLayoutEffect(() => {
    if (!key) return
    active.current = view
    function refresh(event?: StorageEvent) {
      if (event && event.key !== key && event.key !== null) return
      const latest = read(key)
      if (event || latest !== view.raw) {
        // Invalidate queued work immediately, before React commits the warning.
        active.current = null
        setView((old) => (old === view ? { ...view, raw: latest, stale: true, failed: false } : old))
      }
    }
    listeners.add(refresh)
    window.addEventListener('storage', refresh)
    return () => {
      active.current = null
      listeners.delete(refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [key, view])

  function current() {
    if (!key || pending || active.current !== view) return false
    const latest = read(key)
    if (latest === raw && latest !== undefined) return true
    active.current = null
    setView({ ...view, raw: latest, stale: true, failed: false })
    return false
  }

  async function write(next: string | null) {
    if (!current()) return
    setWriting(view)
    try {
      // A read followed by setItem alone cannot serialize two tabs. Fail
      // closed if the browser denies Web Locks or durable storage.
      await navigator.locks.request(key, () => {
        if (!current()) return
        if (next) localStorage.setItem(key, next)
        else localStorage.removeItem(key)
        if (read(key) !== next) throw new Error()
        setView({ ...view, raw: next, failed: false })
        listeners.forEach((refresh) => refresh())
      })
    } catch {
      if (active.current === view) setView({ ...view, failed: true })
    } finally {
      setWriting((old) => (old === view ? undefined : old))
    }
  }

  return {
    saved,
    origin,
    invalid,
    canSave,
    pending,
    warning: raw === undefined || view.failed ? unavailable : view.stale ? changed : '',
    useUrl: () => (saved && current() ? saved : undefined),
    save: async () => {
      if (canSave && origin) await write(origin)
    },
    forget: async () => {
      if (raw != null) await write(null)
    },
  }
}
