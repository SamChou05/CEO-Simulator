import { useRef, useSyncExternalStore } from 'react'

// Other renderers can still see an earlier localStorage value after a write.
// Keep a recovery copy under the new run ID before publishing the normal
// draft. A stale receipt can remove the shared key but never the newer copy.
const head = (slot: string) => 'relay:missions:latest:' + slot
const copy = (slot: string, id: string) => 'relay:missions:revision:' + JSON.stringify([slot, id])
const memory = new Map<string, string>()
const changes = new EventTarget()

function subscribe(notify: () => void) {
  changes.addEventListener('change', notify)
  window.addEventListener('storage', notify)
  return () => {
    changes.removeEventListener('change', notify)
    window.removeEventListener('storage', notify)
  }
}

function read(slot: string) {
  if (memory.has(slot)) return memory.get(slot)!
  try {
    // Prefer the original format, including damaged drafts and legacy writes.
    const text = localStorage.getItem(slot)
    if (text !== null) return text
    const id = localStorage.getItem(head(slot))
    return (id && localStorage.getItem(copy(slot, id))) || ''
  } catch {
    return ''
  }
}

function revision(text: string): string | undefined {
  if (!text) return
  try {
    const id = JSON.parse(text)?.missionId
    if (typeof id === 'string' && id) return id
  } catch {
    // An unreadable legacy draft can still be discarded explicitly.
  }
}

function publish(slot: string, previous: string, text: string) {
  const before = revision(previous)
  const id = revision(text)
  if (id) {
    const key = copy(slot, id)
    localStorage.setItem(key, text)
    try {
      localStorage.setItem(slot, text)
      localStorage.setItem(head(slot), id)
    } catch (error) {
      localStorage.removeItem(key)
      throw error
    }
  } else if (!text && localStorage.getItem(slot) === previous) {
    localStorage.removeItem(slot)
  }
  // Never clear the pointer on receipt. Its target may have changed already.
  // A missing target represents a cleared draft.
  if (before && before !== id) localStorage.removeItem(copy(slot, before))
}

export function useMissionDraft(slot: string, scratch?: Map<string, string>) {
  // A first prompt lives only as long as its draft in this tab. Keep its
  // paired plan and account pins separate from normal saved missions.
  const readCurrent = () => (scratch ? (scratch.get(slot) ?? '') : read(slot))
  const text = useSyncExternalStore(subscribe, readCurrent)
  const latest = useRef(text)
  latest.current = text
  const current = () => latest.current === text && readCurrent() === text
  // A preference can change without rotating the run ID. During publish,
  // another tab may see the new copy before the primary value changes.
  function currentWithCopy(run: string) {
    if (!current()) return false
    if (scratch || memory.has(slot)) return true
    try {
      const saved = localStorage.getItem(copy(slot, run))
      return saved === null || saved === text || revision(saved) !== run
    } catch {
      // Keep the ordinary current() result when storage isn't available.
      return true
    }
  }
  function setText(next: string, temporaryOnly = false) {
    if (!current()) return false
    try {
      if (scratch) scratch.set(slot, next)
      else if (temporaryOnly || memory.has(slot)) memory.set(slot, next)
      else publish(slot, text, next)
    } catch {
      // A receipt for an edit that only reached memory must never remove an
      // earlier saved draft, even if storage access has since returned.
      memory.set(slot, next)
    }
    changes.dispatchEvent(new Event('change'))
    return true
  }
  // A dependent preference write needs the outcome of setText before the next render.
  return {
    text,
    scratch,
    setText,
    current,
    currentWithCopy,
    get temporary() {
      return !scratch && memory.has(slot)
    },
  }
}
