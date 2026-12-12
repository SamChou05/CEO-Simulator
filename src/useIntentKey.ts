import { useState } from 'react'

export const newIntentKey = () =>
  crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-')

// One form can retry even when the previous POST was accepted but its
// response was lost. A successful submit ends this set of attempts.
export function useIntentKey(saved?: Map<string, string>) {
  const [attempts] = useState(() => saved ?? new Map<string, string>())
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
