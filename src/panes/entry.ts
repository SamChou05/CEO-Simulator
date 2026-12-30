import { createContext, useEffect, useState, useRef } from 'react'
import type { Destination } from '../desks/types'

export const OpenPanes = createContext<(() => void) | undefined>(undefined)

function remembered(space: Destination) {
  try {
    return localStorage.getItem('relay:panes:open:' + space) === '1'
  } catch {
    return false
  }
}

export function usePaneMode(space: Destination) {
  const [modes, set] = useState<Record<string, boolean>>({})
  const initial = useRef<Record<string, boolean>>({})
  // Keep the current window stable if a second window changes its preferred mode.
  initial.current[space] ??= remembered(space)
  const enabled = modes[space] ?? initial.current[space]
  function remember(space: Destination, open: boolean) {
    set((prior) => ({ ...prior, [space]: open }))
    try {
      localStorage.setItem('relay:panes:open:' + space, open ? '1' : '0')
    } catch {
      // Opening the shell can still work with IndexedDB alone.
    }
  }
  const toggle = () => remember(space, !enabled)
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.code === 'Backslash' &&
        !event.isComposing &&
        !event.defaultPrevented &&
        !document.querySelector('dialog[open]')
      ) {
        event.preventDefault()
        toggle()
      }
    }
    window.addEventListener('keydown', shortcut, true)
    return () => window.removeEventListener('keydown', shortcut, true)
  })
  return { enabled, toggle, remember }
}
