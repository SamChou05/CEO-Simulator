import { useLayoutEffect, useState } from 'react'

const key = 'relay:feed:hidden'

function initial() {
  let saved = false
  try {
    saved = localStorage.getItem(key) === 'on'
  } catch {
    // A storage failure must not disable the local control.
  }
  return { hidden: saved, saved, temporary: false, generation: 0 }
}

// Keep listening when the sidebar is closed. A second tab can hide a
// screen-shared preview, but only a deliberate local action may reveal it.
export function useFeedPrivacy() {
  const [state, set] = useState(initial)
  useLayoutEffect(() => {
    function changed(event: StorageEvent) {
      if (event.key !== key && event.key !== null) return
      const saved = event.newValue === 'on'
      set((before) => ({
        hidden: saved || before.hidden,
        saved,
        temporary: false,
        // A held press on Hide must not turn into a press on Show.
        generation: before.generation + Number(saved),
      }))
    }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [])
  function toggle() {
    const hidden = !state.hidden
    try {
      if (hidden) localStorage.setItem(key, 'on')
      else localStorage.removeItem(key)
      set({ ...state, hidden, saved: hidden, temporary: false })
    } catch {
      set({ ...state, hidden, temporary: true })
    }
  }
  return { ...state, toggle }
}
