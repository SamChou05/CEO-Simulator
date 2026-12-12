import { useRef } from 'react'
import { useLocalText } from '../localDrafts'

// An old panel callback can outlive a render. A different tab can also write
// before its storage event reaches this panel. Check both before committing.
export function useMissionText(key: string) {
  const entry = useLocalText(key)
  const latest = useRef(entry.text)
  latest.current = entry.text
  function current() {
    if (latest.current !== entry.text) return false
    if (entry.temporary) return true
    try {
      return (localStorage.getItem(key) ?? '') === entry.text
    } catch {
      return true
    }
  }
  return { ...entry, current }
}
