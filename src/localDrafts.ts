import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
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
  append?: true
  runKey?: string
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

type Target = Pick<ChatDraft, 'mode' | 'runKey' | 'turn' | 'append'>
type Position = 'next' | 'last' | undefined

// Appending is a normal assignment on the wire, even for older tabs.
// Mark an explicit choice so it stays separate when a new turn starts.
const placement = (target: Target): Position =>
  target.mode === 'queue' ? 'next' : target.mode === 'assign' && target.append ? 'last' : undefined

type Run = { key?: string; turn?: string }
const identified = (value?: string) => typeof value === 'string' && !!value.trim()

export function useChatDraft(project: string, worker: string, run?: Run, demo = false) {
  const storage = draftKey(project, worker)
  const raw = useSyncExternalStore(subscribe, () => read(storage))
  const saved = parseDraft(raw)
  const text = saved?.text ?? raw
  const [position, setPosition] = useState<Position>(() => {
    if (saved) return placement(saved)
    if (read('relay:composeMode:' + project + ':' + worker) === 'queue') return 'next'
  })
  const beforeTyping = useRef(false)
  const target = (order?: Position): Target => {
    if (order === 'next') return { mode: 'queue' }
    if (order === 'last') return { mode: 'assign', append: true }
    return run ? { mode: 'steer', runKey: run.key, turn: run.turn } : { mode: 'assign' }
  }
  const current = target(position)
  const sameRun = saved?.mode === 'steer' && identified(saved.runKey) && saved.runKey === run?.key
  // Replays use the original request, including older receipts without a run
  // key. A real steering request must always carry its original turn.
  const retry = saved?.submitted === true && (saved.mode !== 'steer' || demo || identified(saved.turn))
  const differentTurn =
    saved?.mode === 'steer' && (!sameRun || (saved.turn !== undefined && saved.turn !== run?.turn))
  const changed =
    !!text &&
    !retry &&
    (!saved ||
      saved.submitted === true ||
      saved.mode !== current.mode ||
      saved.append !== current.append ||
      differentTurn)

  function update(value: string, scope: Target) {
    write(storage, value ? encode({ text: value, key: newIntentKey(), ...scope }) : '')
  }
  function edit(value: string) {
    // Typing, pasting or quoting a reply edits the text, never its target.
    // Treat legacy plain text like a steer with no known run until chosen.
    const { mode, runKey, turn, append }: Target = saved ?? (text ? { mode: 'steer' } : current)
    update(value, { mode, runKey, turn, append })
  }
  useLayoutEffect(() => {
    // The run exists before its first turn ID. Pin only that run's first
    // observed turn and keep the draft key across the connecting transition.
    if (
      sameRun &&
      !saved.submitted &&
      saved.turn === undefined &&
      identified(run?.turn) &&
      read(storage) === raw
    )
      write(storage, encode({ ...saved, turn: run?.turn }))
    // Reset after work drains, except when a user has just chosen a queue
    // position and the worker goes idle before the first keystroke.
    if (text) beforeTyping.current = false
    else if (!run && !beforeTyping.current) setPosition(undefined)
  }, [raw, storage, run?.key, run?.turn])

  function choose(order?: Position) {
    if (read(storage) !== raw || retry) return
    beforeTyping.current = !!order && !text
    setPosition(order)
    if (text && (changed || order !== position)) update(text, target(order))
  }
  function submit() {
    // A different tab can edit or clear a draft before its storage event arrives.
    if (!saved || changed || read(storage) !== raw) return
    if (retry) return saved
    if (saved.mode === 'steer' && !demo && !identified(saved.turn)) return
    const attempt = { ...saved, submitted: true }
    write(storage, encode(attempt))
    return attempt
  }
  return {
    text,
    temporary: temporary.has(storage),
    intentKey: saved?.key,
    setText: edit,
    // A file-backed assignment is a copy. Recheck storage at click time without
    // consuming the message, changing its queue position or marking it as sent.
    copyForTask() {
      if (!saved?.key || saved.submitted || changed || read(storage) !== raw) return
      return { goal: text, key: saved.key }
    },
    // A local command may open a panel. Never consume an unconfirmed
    // submission or replace another tab's newer text.
    localCommand(open: () => boolean) {
      if (retry || read(storage) !== raw) return
      if (open() && read(storage) === raw) edit('')
    },
    choose,
    submit,
    missingRun: !!run && !identified(run.key),
    turnChanged: differentTurn && identified(saved.runKey),
    position: retry ? placement(saved) : position,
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
