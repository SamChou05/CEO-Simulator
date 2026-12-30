import { useLayoutEffect, useRef, useState } from 'react'
import { protectWork } from '../protectWork'

// Requests are per project and editor. A recovery copy never carries selected
// sources, provider permissions or an approval into another window.
type Draft = { key: string; text: string }
const unavailable = 'Could not check saved requests. Reopen the dialog to try again.'
const changed = 'That request changed or is open in another window.'

export function useRequestDraft(space: string, project: string, blocked: (value: string) => boolean) {
  const prefix = 'relay:pane-request:v1:' + space + ':' + project + ':'
  const [initial] = useState(() => prefix + crypto.randomUUID())
  const key = useRef(initial)
  const ownership = useRef<Promise<void>>(undefined)
  const [copies, setCopies] = useState<Draft[]>([])
  const [prompt, set] = useState('')
  const [failure, fail] = useState(false)
  const [notice, report] = useState('')
  const [guard] = useState(protectWork)
  const revision = useRef(0)
  const listing = useRef(0)

  // Never offer another editor's live request for removal. The lock ends on
  // unmount or process exit. Query again on focus after switching windows.
  async function refresh() {
    const ticket = ++listing.current
    try {
      // Snapshot candidates first. A new editor can start while query() is pending.
      const next: Draft[] = []
      for (let n = 0; n < localStorage.length; n++) {
        const id = localStorage.key(n)
        if (!id?.startsWith(prefix) || id === key.current) continue
        const text = localStorage.getItem(id)
        if (text && text.length <= 4000 && !blocked(text)) next.push({ key: id, text })
      }
      const locks = await navigator.locks?.query()
      if (ticket !== listing.current) return
      const active = new Set([...(locks?.held ?? []), ...(locks?.pending ?? [])].map((lock) => lock.name))
      setCopies(next.filter((copy) => !active.has(copy.key) && localStorage.getItem(copy.key) === copy.text))
    } catch {
      if (ticket === listing.current) report(unavailable)
    }
  }

  useLayoutEffect(() => {
    let release: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    ownership.current = held
    navigator.locks
      ?.request(initial, () => held)
      .catch(() => {
        if (ownership.current) report(unavailable)
      })
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      ownership.current = undefined
      listing.current++
      release()
      window.removeEventListener('focus', refresh)
      guard(false)
    }
  }, [guard, initial])

  // A Web Lock protects against cooperating editors, but storage can still
  // be cleared. Recheck the live key so a late event can't undo a retry.
  const backedUp = !!prompt && !failure && !blocked(prompt)
  useLayoutEffect(() => {
    if (!backedUp) return
    function checkBackup(event: Event) {
      try {
        if (localStorage.getItem(key.current) !== null) return
      } catch {
        // Keep the text protected until the user can save a copy again.
      }
      fail(true)
      guard(true)
      event.preventDefault()
    }
    function onStorage(event: StorageEvent) {
      if (event.key === null || event.key === key.current) checkBackup(event)
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener('focus', checkBackup)
    window.addEventListener('relay:can-quit', checkBackup)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('focus', checkBackup)
      window.removeEventListener('relay:can-quit', checkBackup)
    }
  }, [backedUp, guard])

  function write(text: string) {
    revision.current++
    set(text)
    report('')
    try {
      if (text && !blocked(text)) localStorage.setItem(key.current, text)
      else localStorage.removeItem(key.current)
      fail(false)
      guard(blocked(text))
      return true
    } catch {
      fail(true)
      guard(!!text)
      return false
    }
  }

  // Adopt the saved key in place. A second write followed by a delete can
  // leave two copies on abrupt quit, and needs extra space at quota.
  async function recover(copy: Draft, resume?: () => void) {
    const before = revision.current
    const held = ownership.current
    function apply(owned: boolean) {
      if (!held || ownership.current !== held || (resume && (prompt || before !== revision.current))) return
      if ((!owned && (navigator.locks || !resume)) || localStorage.getItem(copy.key) !== copy.text) {
        report(changed)
        void refresh()
        return
      }
      if (!owned) {
        // Without Web Locks resume a separate copy without removing the source.
        resume?.()
        write(copy.text)
        return
      }
      if (resume) {
        key.current = copy.key
        revision.current++
        resume()
        set(copy.text)
        fail(false)
        guard(false)
      } else localStorage.removeItem(copy.key)
      report('')
      listing.current++
      setCopies((items) => items.filter((item) => item.key !== copy.key))
      if (resume) return held
    }
    try {
      if (navigator.locks)
        await navigator.locks.request(copy.key, { ifAvailable: true }, (lock) => apply(!!lock))
      else apply(false)
    } catch {
      if (ownership.current === held) report(unavailable)
    }
  }

  function finish() {
    try {
      localStorage.removeItem(key.current)
      fail(false)
      guard(false)
    } catch {
      // A stale recovery copy is safer than blocking quit for a completed request.
      guard(false)
      fail(true)
    }
  }
  return { prompt, write, copies, recover, notice, failure, finish }
}
