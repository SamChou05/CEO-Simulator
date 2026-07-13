import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { newIntentKey } from './useIntentKey'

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
  const raw = useSyncExternalStore(subscribe, () => read(key))
  const text = key.startsWith('relay:draft:') ? (parseDraft(raw)?.text ?? raw) : raw
  return { text, setText: (text: string) => write(key, text), temporary: temporary.has(key) }
}

export const draftKey = (project: string, worker: string) => 'relay:draft:' + project + ':' + worker

type ChatDraft = {
  text: string
  key: string
  mode: 'queue' | 'assign' | 'steer'
  turn?: string
  submitted?: boolean
}

// Store the text and its request identity in one write. The prefix keeps
// legacy drafts (including pasted JSON) readable without guessing their format.
const prefix = '\u001frelay-chat-v1:'
const encode = (draft: ChatDraft) => prefix + JSON.stringify(draft)
function parseDraft(raw: string): ChatDraft | undefined {
  if (!raw.startsWith(prefix)) return
  try {
    const draft = JSON.parse(raw.slice(prefix.length))
    if (
      typeof draft?.text === 'string' &&
      typeof draft.key === 'string' &&
      ['queue', 'assign', 'steer'].includes(draft.mode)
    )
      return draft
  } catch {
    // Keep even an unreadable draft editable.
  }
}

export function useChatDraft(project: string, worker: string, running: boolean, turn?: string) {
  const storage = draftKey(project, worker)
  const raw = useSyncExternalStore(subscribe, () => read(storage))
  const saved = parseDraft(raw)
  const text = saved?.text ?? raw
  const [queue, setQueue] = useState(() =>
    saved ? saved.mode === 'queue' : read('relay:composeMode:' + project + ':' + worker) === 'queue',
  )
  const target = (next: boolean): Pick<ChatDraft, 'mode' | 'turn'> =>
    next ? { mode: 'queue' } : running ? { mode: 'steer', turn } : { mode: 'assign' }
  const current = target(queue)
  const retry = saved?.submitted
  const changed =
    !!saved && !retry && (saved.mode !== current.mode || (!!saved.turn && saved.turn !== current.turn))

  function update(value: string, next = queue) {
    write(storage, value ? encode({ text: value, key: newIntentKey(), ...target(next) }) : '')
  }
  useLayoutEffect(() => {
    // Give old text-only drafts a shared identity before either tab can send.
    if (text && !saved && read(storage) === raw) update(text)
    if (queue && !running && !text) setQueue(false)
  }, [raw, storage, running, queue])

  function choose(next: boolean) {
    if (read(storage) !== raw || retry) return
    setQueue(next)
    if (text && (changed || next !== queue)) update(text, next)
  }
  function submit() {
    // A different tab can edit or clear a draft before its storage event arrives.
    if (!saved || changed || read(storage) !== raw) return
    if (retry) return saved
    const attempt = { ...saved, ...current, submitted: true }
    write(storage, encode(attempt))
    return attempt
  }
  return {
    text,
    temporary: temporary.has(storage),
    setText: update,
    choose,
    submit,
    queueNext: retry ? saved.mode === 'queue' : queue,
    retry: retry ? saved.mode : undefined,
    changed,
  }
}

// A user may type another message, switch threads or close the drawer before
// Codex accepts an in-flight send. Clear only the submitted version.
export function clearSentDraft(project: string, worker: string, original: string, request?: string) {
  const key = draftKey(project, worker)
  const raw = read(key)
  const saved = parseDraft(raw)
  if (saved ? saved.key === request && saved.text === original : raw === original) write(key, '')
}
