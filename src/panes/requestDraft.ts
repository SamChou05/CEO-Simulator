import { useLayoutEffect, useState } from 'react'
import { protectWork } from '../protectWork'

// Requests are per project and editor. A recovery copy never carries selected
// sources, provider permissions or an approval into another window.
type Draft = { key: string; text: string }
function previous(prefix: string) {
  const copies: Draft[] = []
  try {
    for (let n = 0; n < localStorage.length; n++) {
      const key = localStorage.key(n)
      if (!key?.startsWith(prefix)) continue
      const text = localStorage.getItem(key)
      if (text && text.length <= 4000) copies.push({ key, text })
    }
  } catch {}
  return copies
}

export function useRequestDraft(space: string, project: string, blocked: (value: string) => boolean) {
  const prefix = 'relay:pane-request:v1:' + space + ':' + project + ':'
  const [key] = useState(() => prefix + crypto.randomUUID())
  const [copies, setCopies] = useState(() => previous(prefix))
  const [prompt, set] = useState('')
  const [failure, fail] = useState(false)
  const [guard] = useState(protectWork)
  useLayoutEffect(() => () => guard(false), [guard])
  function write(text: string) {
    set(text)
    try {
      if (text && !blocked(text)) localStorage.setItem(key, text)
      else localStorage.removeItem(key)
      fail(false)
      guard(blocked(text))
      return true
    } catch {
      fail(true)
      guard(!!text)
      return false
    }
  }
  function discard(copy: Draft) {
    try {
      if (localStorage.getItem(copy.key) === copy.text) localStorage.removeItem(copy.key)
      setCopies(previous(prefix).filter((c) => c.key !== key))
    } catch {
      fail(true)
    }
  }
  function sent() {
    try {
      localStorage.removeItem(key)
      fail(false)
      guard(false)
    } catch {
      // A stale recovery copy is safer than blocking quit for a completed request.
      guard(false)
      fail(true)
    }
  }
  return { prompt, write, copies, discard, failure, sent }
}
