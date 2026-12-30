import { useEffect, useState } from 'react'
import { blockedPaneText } from '../../server/pane-sharing.mjs'
import { protectWork } from '../protectWork'
import { validPrompt } from './request'

type Copy = { key: string; at: number }
type State = { text: string; error: string; blocked: boolean }
type Question = ReturnType<typeof question>

// Keep ownership across closing the workspace. The browser releases the lock
// when this window goes away. A duplicate tab may inherit sessionStorage.
const questions = new Map<string, Question>()
const slot = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const temporary = 'This question may be lost on restart. Keep this window open or copy your text.'
const sensitive =
  'Remove credentials, URLs or unsafe characters to save or send. This question stays in memory.'

function blocked(text: string) {
  return !validPrompt(text) || blockedPaneText(text)
}

function read(key: string) {
  const raw = localStorage.getItem(key)
  if (!raw) return
  try {
    const { text, at } = JSON.parse(raw)
    if (validPrompt(text) && text && !blocked(text) && Number.isSafeInteger(at) && at > 0 && at < 8.64e15)
      return { text, at }
  } catch {}
}

function claim(key: string, accept: () => boolean) {
  return new Promise<boolean>((resolve, reject) => {
    navigator.locks
      .request(key, { ifAvailable: true }, (lock) => {
        if (!lock || !accept()) return resolve(false)
        resolve(true)
        // Hold until the document closes, including while another workspace is open.
        return new Promise<void>(() => {})
      })
      .catch(reject)
  })
}

function question(project: string) {
  const session = 'relay:linked-prompt:v1:' + project
  const prefix = 'relay:linked-question:v2:' + project + ':'
  const protect = protectWork()
  let key = ''
  let lastSaved: number | null = null
  let state: State = { text: '', error: '', blocked: false }
  const matches = (value: unknown): value is string =>
    typeof value === 'string' && value.startsWith(prefix) && slot.test(value.slice(prefix.length))

  function write(text: string) {
    const privateText = blocked(text)
    const keep = !!text && !privateText
    let durable = !!key
    let remembered = true
    try {
      if (key && keep) {
        const at = Math.max(Date.now(), (lastSaved ?? 0) + 1)
        localStorage.setItem(key, JSON.stringify({ text, at }))
        lastSaved = at
      } else if (key) {
        localStorage.removeItem(key)
        lastSaved = null
      }
    } catch {
      durable = false
    }
    try {
      // A copied session must never overwrite a newer durable copy on reload.
      if (keep)
        sessionStorage.setItem(session, JSON.stringify(durable ? { key } : { key, text, base: lastSaved }))
      else sessionStorage.removeItem(session)
    } catch {
      remembered = false
    }
    let error = ''
    if (privateText) error = sensitive
    else if (text && !durable) error = temporary
    else if (!remembered || (!durable && key))
      error = text
        ? 'Saved on this device. You may need to resume the question after reload.'
        : 'Could not clear a saved copy. Retry before closing.'
    protect(privateText || (!!text && !durable))
    state = { text, blocked: privateText, error }
    return state
  }

  async function start() {
    let saved
    try {
      saved = JSON.parse(sessionStorage.getItem(session) ?? 'null')
    } catch {}
    // Older versions saved the raw question in sessionStorage only.
    let text = validPrompt(saved) ? saved : saved?.key === '' && validPrompt(saved.text) ? saved.text : ''
    try {
      if (navigator.locks) {
        if (matches(saved?.key)) {
          const restored = await claim(saved.key, () => {
            const current = read(saved.key)
            if (validPrompt(saved.text)) {
              text = saved.text
              // A tab-only backup can outlive its original window. Fork it
              // if another editor since changed or removed the durable copy.
              if (saved.base !== (current?.at ?? null)) return false
            } else if (current) {
              state = { text: current.text, error: '', blocked: false }
            }
            lastSaved = current?.at ?? null
            key = saved.key
            return true
          })
          if (restored && state.text) return
        }
        if (!key) {
          const fresh = prefix + crypto.randomUUID()
          if (await claim(fresh, () => true)) key = fresh
        }
      }
    } catch {
      if (!text) return
    }
    if (text || saved) write(text)
  }

  async function copies() {
    if (!navigator.locks) return []
    const active = new Set((await navigator.locks.query()).held?.map((entry) => entry.name))
    const copies: Copy[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const candidate = localStorage.key(i)
      if (!matches(candidate) || candidate === key || active.has(candidate)) continue
      const copy = read(candidate)
      if (copy) copies.push({ key: candidate, at: copy.at })
    }
    return copies.sort((a, b) => b.at - a.at)
  }

  async function resume(copy: Copy) {
    if (!matches(copy.key) || state.text || state.error) return false
    return claim(copy.key, () => {
      const draft = read(copy.key)
      if (!draft || draft.at !== copy.at || state.text) return false
      key = copy.key
      lastSaved = draft.at
      write(draft.text)
      return true
    })
  }

  const ready = start()
  return { ready, current: () => state, write, copies, resume }
}

export function useQuestionDraft(project: string) {
  const [draft] = useState(() => {
    if (!questions.has(project)) questions.set(project, question(project))
    return questions.get(project)!
  })
  const [state, show] = useState(draft.current)
  const [copies, list] = useState<Copy[]>([])
  const [ready, setReady] = useState(false)
  const [problem, report] = useState('')
  useEffect(() => {
    let active = true
    async function refresh() {
      try {
        const next = await draft.copies()
        if (active) list(next)
      } catch {
        if (active) report('Could not check for saved questions.')
      }
    }
    void draft.ready.then(() => {
      if (!active) return
      show(draft.current())
      setReady(true)
      void refresh()
    })
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      window.removeEventListener('focus', refresh)
    }
  }, [draft])

  async function resume(copy: Copy) {
    setReady(false)
    try {
      const next = await draft.resume(copy)
      list((items) => items.filter((item) => item.key !== copy.key))
      if (!next) {
        report('That question changed or is open in another window.')
        return false
      }
      show(draft.current())
      report('')
      return true
    } catch {
      report('Could not open the saved question.')
    } finally {
      setReady(true)
    }
  }

  function write(text: string) {
    report('')
    show(draft.write(text))
  }
  async function retry() {
    if (state.error) write(state.text)
    try {
      list(await draft.copies())
      report('')
    } catch {
      report('Could not check for saved questions.')
    }
  }
  return { ...state, error: state.error || problem, ready, write, copies, resume, retry }
}
