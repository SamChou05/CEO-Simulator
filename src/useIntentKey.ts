import { useRef } from 'react'

export const newIntentKey = () =>
  crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-')

// Source-backed drafts keep the same attempts across Back and reopen.
// A successful submit ends this set of attempts.
export function useIntentKey(saved?: Map<string, string>) {
  const local = useRef(new Map<string, string>())
  const attempts = saved ?? local.current
  function keyFor(payload: unknown) {
    const signature = JSON.stringify(payload)
    const previous = attempts.get(signature)
    if (previous) return previous
    const key = newIntentKey()
    attempts.set(signature, key)
    return key
  }
  return { keyFor, clear: () => attempts.clear() }
}
