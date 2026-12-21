import type { KeyboardEvent } from 'react'

export function layoutButtonKey(event: KeyboardEvent) {
  if (event.target instanceof HTMLButtonElement) guardEnterRepeat(event)
}

// Quick search and layout buttons activate on keydown. The next repeat
// can land on a restored draft or its Send button before keyup.
export function guardEnterRepeat(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.defaultPrevented) return
  if (event.repeat || event.nativeEvent.isComposing) return event.preventDefault()
  const held = new AbortController()
  const capture = { capture: true, signal: held.signal }
  window.addEventListener(
    'keydown',
    (next) => {
      if (next.key !== 'Enter') return
      if (!next.repeat || next.isComposing) return held.abort()
      next.preventDefault()
      next.stopPropagation()
    },
    capture,
  )
  window.addEventListener(
    'keyup',
    (next) => {
      if (next.key === 'Enter') held.abort()
    },
    capture,
  )
  window.addEventListener('blur', () => held.abort(), { signal: held.signal })
}
