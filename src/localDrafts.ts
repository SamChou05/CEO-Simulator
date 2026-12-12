import { useSyncExternalStore } from 'react'

// Keep stacked thread drawers and other tabs in sync. A storage error still
// leaves the current text editable for this session.
const temporary = new Map<string, string>()
const listeners = new Set<() => void>()

function subscribe(callback: () => void) {
  listeners.add(callback)
  window.addEventListener('storage', callback)
  return () => {
    listeners.delete(callback)
    window.removeEventListener('storage', callback)
  }
}

function read(key: string) {
  if (temporary.has(key)) return temporary.get(key)!
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}

function write(key: string, text: string) {
  try {
    if (text) localStorage.setItem(key, text)
    else localStorage.removeItem(key)
    temporary.delete(key)
  } catch {
    temporary.set(key, text)
  }
  listeners.forEach((fn) => fn())
}

export function useLocalText(key: string) {
  const text = useSyncExternalStore(subscribe, () => read(key))
  return { text, setText: (text: string) => write(key, text), temporary: temporary.has(key) }
}

export const draftKey = (project: string, worker: string) => 'relay:draft:' + project + ':' + worker

// A user may type another message, switch threads or close the drawer before
// Codex accepts an in-flight send. Clear only the submitted version.
export function clearSentDraft(project: string, worker: string, original: string) {
  const key = draftKey(project, worker)
  if (read(key) === original) write(key, '')
}
