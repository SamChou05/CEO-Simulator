import { useSyncExternalStore, type ComponentType } from 'react'

// Show a requested pane as soon as its code arrives. A Suspense retry can
// otherwise keep the opening message on screen for several hundred ms.
export function onDemand<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
  label = 'Opening…',
) {
  let result: { View: ComponentType<P> } | { error: unknown } | undefined
  let pending: Promise<void> | undefined
  function subscribe(refresh: () => void) {
    // One import across mounts, including a close/reopen while still loading.
    // Keep failures too so PanelBoundary can offer the usual reload action.
    let active = true
    pending ??= load().then(
      ({ default: View }) => {
        result = { View }
      },
      (error) => {
        result = { error }
      },
    )
    if (!result)
      pending.then(() => {
        if (active) refresh()
      })
    return () => {
      active = false
    }
  }
  return function OnDemand(props: P) {
    const loaded = useSyncExternalStore(subscribe, () => result)
    if (!loaded)
      return (
        <div role="status" className="blank">
          {label}
        </div>
      )
    if ('error' in loaded) throw loaded.error
    return <loaded.View {...props} />
  }
}
