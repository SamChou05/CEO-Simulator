import { useLayoutEffect, useRef, type RefObject } from 'react'

// An uncovered dock may share the screen with several other active panes.
// Don't open a dialog over newer work while a source check is in flight.
// Disabling the initiating button can blur it, so watch for a positive
// focus change or a click in another pane.
export function useDockedHandoff(host: RefObject<HTMLElement | null>, pending: boolean) {
  const active = useRef(true)
  useLayoutEffect(() => {
    active.current = true
    if (!pending) return
    const events = new AbortController()
    const { signal } = events
    function leave(event: Event) {
      const pane = host.current?.closest('.files-view[data-files-docked="true"], .terminal-dock')
      if (!pane || (event.target instanceof Node && pane.contains(event.target))) return
      active.current = false
      events.abort()
    }
    document.addEventListener('focusin', leave, { capture: true, signal })
    document.addEventListener('pointerdown', leave, { capture: true, signal })
    document.addEventListener('visibilitychange', leave, { signal })
    window.addEventListener('blur', leave, { signal })
    return () => events.abort()
  }, [host, pending])
  return active
}
