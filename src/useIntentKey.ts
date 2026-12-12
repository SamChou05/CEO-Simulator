import { useRef } from 'react'

export const newIntentKey = () =>
  crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-')

// Source-backed drafts keep the same attempts across Back and reopen.
// A successful submit ends this set of attempts.
export function useIntentKey(saved?: Map<string, string>) {
  const attempts = useRef(saved ?? new Map<string, string>())
  function keyFor(payload: unknown) {
    const signature = JSON.stringify(payload)
    const previous = attempts.current.get(signature)
    if (previous) return previous
    const key = newIntentKey()
    attempts.current.set(signature, key)
    return key
  }
  return { keyFor, clear: () => attempts.current.clear() }
}
