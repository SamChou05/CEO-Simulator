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

export { read as readLocalText }

const storageUnavailable = 'Could not save to browser storage. Free up space or allow storage and try again.'

function write(key: string, text: string, durable = false) {
  try {
    if (text) localStorage.setItem(key, text)
    else localStorage.removeItem(key)
    temporary.delete(key)
  } catch {
    if (durable) throw Error(storageUnavailable)
    temporary.set(key, text)
  }
  listeners.forEach((fn) => fn())
}

function updateDurably(key: string, update: (current: string) => string) {
  let current: string
  try {
    current = localStorage.getItem(key) ?? ''
  } catch {
    throw Error(storageUnavailable)
  }
  write(key, update(current), true)
}

// A list only needs presence. Keep the selection and the draft icons in sync
// with one subscription, without rerendering the list on every keystroke.
export function useDraftPresence(keys: string[]) {
  return useSyncExternalStore(subscribe, () => keys.map((key) => (read(key) ? '1' : '0')).join(''))
}

export function useLocalText(key: string) {
  const raw = useSyncExternalStore(subscribe, () => read(key))
  const text = key.startsWith('relay:draft:') ? (parseDraft(raw)?.text ?? raw) : raw
  return {
    text,
    setText: (text: string) => write(key, text),
    updateText: (update: (latest: string) => string) => write(key, update(read(key))),
    updateDurably: (update: (latest: string) => string) => updateDurably(key, update),
    temporary: temporary.has(key),
  }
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
  subagentKeys?: string[]
  literal?: true
}

// Store the text and its request identity in one write. The prefix keeps
// legacy drafts (including pasted JSON) readable without guessing their format.
const prefix = '\u001frelay-chat-v1:'
// Store the editor and the other drafts together. A switch is one storage
// write, including the original run identity and queue position on each side.
function encode(active: ChatDraft | undefined, parked: ChatDraft[]) {
  if (!parked.length) return active ? prefix + JSON.stringify(active) : ''
  return (
    prefix +
    JSON.stringify({
      ...active,
      text: active?.text ?? '',
      key: active?.key ?? '',
      mode: active?.mode ?? 'assign',
      parked,
    })
  )
}

function valid(entry: ChatDraft) {
  return (
    typeof entry?.text === 'string' &&
    typeof entry.key === 'string' &&
    ['queue', 'assign', 'steer'].includes(entry.mode)
  )
}

function parseDraft(raw: string): (ChatDraft & { parked?: ChatDraft[] }) | undefined {
  if (!raw.startsWith(prefix)) return
  try {
    const draft = JSON.parse(raw.slice(prefix.length))
    if (
      valid(draft) &&
      (draft.parked === undefined ||
        (Array.isArray(draft.parked) &&
          draft.parked.every(
            (item: ChatDraft) =>
              valid(item) && item.key && item.text && !item.submitted && !('parked' in item),
          )))
    )
      return draft
  } catch {
    // Keep even an unreadable draft editable.
  }
}

function unpack(raw: string) {
  const data = parseDraft(raw)
  if (!data) return { text: raw, saved: undefined, parked: [] as ChatDraft[] }
  const { parked = [], ...entry } = data
  return { text: entry.text, saved: entry.text ? entry : undefined, parked }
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
  const { text, saved, parked } = unpack(raw)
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

  function update(value: string, scope: Target, literal: boolean | undefined = saved?.literal) {
    const keepLiteral = literal && value.trimStart().startsWith('/') ? { literal: true as const } : {}
    write(
      storage,
      encode(value ? { text: value, key: newIntentKey(), ...scope, ...keepLiteral } : undefined, parked),
    )
  }
  function switchDraft(item?: ChatDraft) {
    if (saved?.submitted || read(storage) !== raw || (item ? !parked.includes(item) : !text.trim()))
      return false
    const others = parked.filter((d) => d !== item)
    if (text) others.unshift(saved ?? { text, key: newIntentKey(), mode: 'steer' })
    beforeTyping.current = false
    setPosition(item ? placement(item) : undefined)
    write(storage, encode(item, others))
    return true
  }
  function edit(value: string) {
    if (read(storage) !== raw) return
    // Typing, pasting or quoting a reply edits the text, never its target.
    // Treat legacy plain text like a steer with no known run until chosen.
    const { mode, runKey, turn, append }: Target = saved ?? (text ? { mode: 'steer' } : current)
    const unchangedCommand =
      saved?.literal && text.trimStart().split(/\s/, 1)[0] === value.trimStart().split(/\s/, 1)[0]
    update(value, { mode, runKey, turn, append }, unchangedCommand ? true : false)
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
      write(storage, encode({ ...saved, turn: run?.turn }, parked))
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
  function submit(subagentKeys: string[] = []) {
    // A different tab can edit or clear a draft before its storage event arrives.
    if (!saved || changed || read(storage) !== raw) return
    if (retry) return saved
    if (saved.mode === 'steer' && !demo && !identified(saved.turn)) return
    // Retries must keep the original account scope even after a profile change.
    const attempt = {
      ...saved,
      submitted: true,
      subagentKeys: saved.mode !== 'steer' && subagentKeys.length ? subagentKeys : undefined,
    }
    write(storage, encode(attempt, parked))
    return attempt
  }
  return {
    text,
    temporary: temporary.has(storage),
    intentKey: saved?.key,
    parked,
    switchDraft,
    canSwitch: !saved?.submitted,
    literal: saved?.literal,
    // Expanding a saved command is an edit. Preserve the original turn and
    // queue position, even if another turn started while filling the fields.
    insertPrompt(value: string) {
      if (!value.trim() || saved?.submitted || read(storage) !== raw) return false
      const { mode, runKey, turn, append }: Target = saved ?? (text ? { mode: 'steer' } : current)
      update(value, { mode, runKey, turn, append }, true)
      return true
    },
    discard(item: ChatDraft) {
      if (read(storage) !== raw || !parked.includes(item) || saved?.submitted) return false
      write(
        storage,
        encode(
          saved,
          parked.filter((d) => d !== item),
        ),
      )
      return true
    },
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
  const { saved, parked } = unpack(raw)
  if (saved ? saved.key === request && saved.text === original : raw === original)
    write(key, encode(undefined, parked))
}
