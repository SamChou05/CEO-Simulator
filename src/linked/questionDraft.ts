import { useEffect, useState, useSyncExternalStore } from 'react'
import { protectWork } from '../protectWork'
import { blocked, questionStore, type SavedQuestion } from './questionStore'
import { validPrompt } from './request'

type Copy = { key: string; at: number }
type State = { text: string; error: string; blocked: boolean }
type Question = ReturnType<typeof question>

// Keep ownership across closing the workspace. The browser releases the lock
// when this window goes away. A duplicate tab may inherit sessionStorage.
const questions = new Map<string, Question>()
const temporary = 'This question may be lost on restart. Keep this window open or copy your text.'
const sensitive =
  'Remove credentials, URLs or unsafe characters to save or send. This question stays in memory.'
const uncleared = 'Could not clear a saved copy. Retry before closing.'

function claim(key: string, accept: () => boolean | Promise<boolean>) {
  return new Promise<boolean>((resolve, reject) => {
    navigator.locks
      .request(key, { ifAvailable: true }, async (lock) => {
        if (!lock || !(await accept())) return resolve(false)
        resolve(true)
        // Hold until the document closes, including while another workspace is open.
        return new Promise<void>(() => {})
      })
      .catch(reject)
  })
}

function question(project: string) {
  const store = questionStore(project)
  const session = 'relay:linked-prompt:v1:' + project
  const protect = protectWork()
  const listeners = new Set<() => void>()
  let key = ''
  let lastSaved: number | null = null
  let state: State = { text: '', error: '', blocked: false }
  let pending: { row: SavedQuestion | null } | undefined
  let saving: Promise<void> | undefined
  let restoreFailed = false

  function show(next: State) {
    state = next
    for (const listener of listeners) listener()
  }

  function subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  // Only in-flight or failed saves need a tab-local backup. A copied session
  // must never replace an independently updated durable question.
  function remember(row: SavedQuestion | null, committed: boolean) {
    try {
      if (!row) sessionStorage.removeItem(session)
      else
        sessionStorage.setItem(
          session,
          JSON.stringify(committed ? { key } : { key, ...row, base: lastSaved }),
        )
      return true
    } catch {
      return false
    }
  }

  async function fresh() {
    const id = store.fresh()
    if (!(await claim(id, () => true))) throw Error()
    key = id
  }

  // Serialize writes and skip superseded keystrokes. Only the last transaction
  // can release quit protection, even if the editor has since unmounted.
  async function flush() {
    while (pending) {
      const job = pending
      let committed = false
      try {
        if (!key) {
          await fresh()
          remember(pending.row, false)
        }
        await store.save(key, job.row)
        lastSaved = job.row?.at ?? null
        committed = true
      } catch {}
      if (job !== pending) {
        remember(pending.row, false)
        continue
      }
      pending = undefined
      const remembered = remember(job.row, committed)
      let error = ''
      if (!job.row && (!committed || !remembered)) error = uncleared
      else if (!committed) error = temporary
      else if (!remembered) error = 'Saved on this device. You may need to resume the question after reload.'
      if (state.blocked)
        error = error ? sensitive + ' Clear the text to retry removing the saved copy.' : sensitive
      protect(state.blocked || !committed || (!job.row && !remembered))
      show({ ...state, error })
    }
    saving = undefined
  }

  function write(text: string) {
    restoreFailed = false
    const unsafe = blocked(text)
    const at = Math.max(Date.now(), (pending?.row?.at ?? lastSaved ?? 0) + 1)
    const row = text && !unsafe ? { text, at } : null
    protect(true)
    pending = { row }
    remember(row, false)
    show({ text, error: unsafe ? sensitive : '', blocked: unsafe })
    saving ??= flush()
  }

  async function start() {
    let saved
    try {
      saved = JSON.parse(sessionStorage.getItem(session) ?? 'null')
    } catch {}
    // Older versions saved the raw question in sessionStorage only.
    let text = validPrompt(saved) ? saved : saved?.key === '' && validPrompt(saved.text) ? saved.text : ''
    restoreFailed = false
    try {
      if (store.matches(saved?.key)) {
        const restored = await claim(saved.key, async () => {
          const current = await store.read(saved.key)
          if (validPrompt(saved.text) && saved.text) {
            text = saved.text
            // A tab-only backup can outlive its original window. Fork it
            // if another editor since changed or removed the durable copy.
            const alreadySaved = current && current.at === saved.at && current.text === text
            if (!alreadySaved && saved.base !== (current?.at ?? null)) return false
          } else if (current) text = current.text
          lastSaved = current?.at ?? null
          key = saved.key
          return true
        })
        if (restored && text && !saved.text && store.isCurrent(key)) {
          // Reopening an already committed draft is a read, not a new edit.
          protect(false)
          show({ text, error: '', blocked: false })
          return
        }
        if (!restored && !text) {
          sessionStorage.removeItem(session)
          if (state.text) write(state.text)
          else show({ text: '', error: '', blocked: false })
          return
        }
      }
      if (text || saved) write(text)
      else {
        await fresh()
        show({ text: '', error: '', blocked: false })
      }
    } catch {
      restoreFailed = true
      const fallback = validPrompt(saved?.text) ? saved.text : ''
      protect(!!fallback)
      show({
        text: fallback,
        error: 'Could not restore this question. Retry before editing.',
        blocked: blocked(fallback),
      })
    }
  }

  async function copies() {
    const rows = await store.list()
    const active = new Set((await navigator.locks.query()).held?.map((entry) => entry.name))
    const copies: Copy[] = []
    for (const [candidate, copy] of rows) {
      if (copy && candidate !== key && !active.has(candidate)) copies.push({ key: candidate, at: copy.at })
    }
    return copies.sort((a, b) => b.at - a.at)
  }

  async function resume(copy: Copy) {
    await saving
    if (!store.matches(copy.key) || state.text || state.error) return false
    return claim(copy.key, async () => {
      const draft = await store.read(copy.key)
      if (!draft || draft.at !== copy.at || state.text) return false
      key = copy.key
      lastSaved = draft.at
      write(draft.text)
      return true
    })
  }

  async function retry() {
    if (restoreFailed) await start()
    else if (state.error) write(state.text)
    await saving
  }

  const ready = start()
  return { ready, current: () => state, subscribe, write, copies, resume, retry }
}

export function useQuestionDraft(project: string) {
  const [draft] = useState(() => {
    if (!questions.has(project)) questions.set(project, question(project))
    return questions.get(project)!
  })
  const state = useSyncExternalStore(draft.subscribe, draft.current)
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
    draft.write(text)
  }
  async function retry() {
    setReady(false)
    try {
      await draft.retry()
      list(await draft.copies())
      report('')
    } catch {
      report('Could not check for saved questions.')
    } finally {
      setReady(true)
    }
  }
  return { ...state, error: state.error || problem, ready, write, copies, resume, retry }
}
