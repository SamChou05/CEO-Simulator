import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { DockControls, validFrame, type DockFrame } from './DockControls'
import './files-dock.css'

// Geometry is a workspace preference. Opening Files and choosing a path are
// separate, ephemeral actions, never restored by a named layout.
export type FilesDockPrefs = { side: 'left' | 'right'; width: number; frame?: DockFrame }
const initial: FilesDockPrefs = { side: 'right', width: 410 }
const minimum = 310
const maximum = 820
const key = 'relay:files-dock:v1'
const changed = 'relay:files-dock'
const temporary = new Map<string, string>()
// Named layouts read the selected project's geometry even when Files is closed.
let activeKey = key

export function validFilesDock(value: unknown): value is FilesDockPrefs {
  const prefs = value as FilesDockPrefs | undefined
  return (
    (prefs?.side === 'left' || prefs?.side === 'right') &&
    Number.isInteger(prefs.width) &&
    prefs.width >= minimum &&
    prefs.width <= maximum &&
    (prefs.frame === undefined || validFrame(prefs.frame)) &&
    Object.keys(prefs).every((field) => field === 'side' || field === 'width' || field === 'frame')
  )
}

function current(scope = activeKey): string | null {
  try {
    return temporary.get(scope) ?? localStorage.getItem(scope) ?? (scope === key ? null : current(key))
  } catch {
    return null
  }
}

export function readFilesDock(text = current()): FilesDockPrefs {
  try {
    const value: unknown = JSON.parse(text ?? 'null')
    if (validFilesDock(value)) return value
  } catch {
    // Leave an unreadable preference alone until the user changes it.
  }
  return initial
}

function store(scope: string, { side, width, frame }: FilesDockPrefs) {
  const text = JSON.stringify({ side, width, frame })
  try {
    localStorage.setItem(scope, text)
    temporary.delete(scope)
  } catch {
    temporary.set(scope, text)
  }
}

// Workspace layouts still set the default dock side and width. Only the
// project being restored receives a floating window.
export function writeFilesDock(prefs: FilesDockPrefs) {
  if (activeKey !== key) store(key, { side: prefs.side, width: prefs.width })
  store(activeKey, prefs)
  window.dispatchEvent(new Event(changed))
}

function subscribe(refresh: () => void) {
  const storage = (event: StorageEvent) => {
    if (!event.key || event.key === key || event.key === activeKey) {
      if (event.key) temporary.delete(event.key)
      else temporary.clear()
      refresh()
    }
  }
  window.addEventListener('storage', storage)
  window.addEventListener(changed, refresh)
  return () => {
    window.removeEventListener('storage', storage)
    window.removeEventListener(changed, refresh)
  }
}

export function useFilesDock(project?: string) {
  const scope = project ? key + ':' + project : key
  useLayoutEffect(() => {
    activeKey = scope
    return () => {
      activeKey = key
    }
  }, [scope])
  const prefs = readFilesDock(useSyncExternalStore(subscribe, () => current(scope)))
  const [preview, setPreview] = useState<number>()
  function change(patch: Partial<FilesDockPrefs>) {
    store(scope, { ...prefs, ...patch })
    window.dispatchEvent(new Event(changed))
  }
  return { ...prefs, width: preview ?? prefs.width, preference: prefs.width, setPreview, change }
}

export function FilesDivider({ dock, max }: { dock: ReturnType<typeof useFilesDock>; max: number }) {
  const { side, width, preference, frame, setPreview, change } = dock
  const direction = side === 'left' ? 1 : -1
  const limit = Math.min(maximum, Math.floor(max))
  const size = Math.min(width, limit)
  const fit = (n: number) => Math.min(limit, Math.max(minimum, Math.round(n)))
  const drag = useRef<{ id: number; x: number; size: number } | null>(null)

  function cancel() {
    drag.current = null
    setPreview(undefined)
  }
  useEffect(() => {
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('blur', cancel)
      cancel()
    }
  }, [limit, side, preference, frame?.floating])

  function resize(next?: number) {
    if (next === undefined) change({ width: initial.width })
    else if (fit(next) !== size) change({ width: fit(next) })
  }

  return (
    <>
      {limit > minimum && (
        <div
          className="files-divider"
          role="separator"
          tabIndex={0}
          aria-label="Resize files"
          aria-description="Drag or use the arrow keys. Double-click or press Enter to reset."
          aria-orientation="vertical"
          aria-valuemin={minimum}
          aria-valuemax={limit}
          aria-valuenow={size}
          aria-valuetext={size + ' pixels'}
          title="Resize files · Double-click to reset"
          onPointerDown={(event) => {
            if (drag.current || !event.isPrimary || event.button !== 0) return
            event.currentTarget.setPointerCapture(event.pointerId)
            event.currentTarget.focus({ preventScroll: true })
            drag.current = { id: event.pointerId, x: event.clientX, size }
          }}
          onPointerMove={(event) => {
            const start = drag.current
            if (start?.id !== event.pointerId) return
            setPreview(fit(start.size + direction * (event.clientX - start.x)))
          }}
          onPointerUp={(event) => {
            const start = drag.current
            if (start?.id !== event.pointerId) return
            const next = fit(start.size + direction * (event.clientX - start.x))
            cancel()
            if (next !== start.size) change({ width: next })
          }}
          onPointerCancel={cancel}
          onLostPointerCapture={cancel}
          onDoubleClick={() => resize()}
          onKeyDown={(event) => {
            if (event.metaKey || event.ctrlKey || event.altKey) return
            const step = direction * (event.shiftKey ? 40 : 10)
            if (drag.current && event.key === 'Escape') cancel()
            else if (drag.current) return
            else if (event.key === 'ArrowLeft') resize(size - step)
            else if (event.key === 'ArrowRight') resize(size + step)
            else if (event.key === 'Home') resize(minimum)
            else if (event.key === 'End') resize(limit)
            else if (event.key === 'Enter') resize()
            else return
            event.preventDefault()
            event.stopPropagation()
          }}
        />
      )}
      <DockControls
        filesWidth={size}
        end={side === 'right'}
        frame={frame}
        save={(end, frame) => change({ side: end ? 'right' : 'left', frame })}
      />
    </>
  )
}
