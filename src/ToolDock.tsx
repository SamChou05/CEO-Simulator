import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { GripVertical, Maximize2, Minimize2, PanelLeft, PanelRight, PictureInPicture2 } from 'lucide-react'
import './tool-dock.css'

type Position = 'left' | 'float' | 'right'
type Placement = { position: Position; full: boolean; width: number; x: number; y: number }
type Drag = { id: number; x: number; y: number; start: Placement }
const positions = [
  ['left', 'Dock panel left', PanelLeft],
  ['float', 'Float panel', PictureInPicture2],
  ['right', 'Dock panel right', PanelRight],
] as const
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(n)))

function read(key: string, width: number): Placement {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (
      positions.some(([id]) => id === value?.position) &&
      typeof value.full === 'boolean' &&
      [value.width, value.x, value.y].every(Number.isSafeInteger) &&
      value.width > 0
    ) {
      const { position, full, width, x, y } = value
      return { position, full, width, x, y }
    }
  } catch {
    // A blocked or invalid preference should never prevent opening a tool.
  }
  return { position: 'float', full: false, width, x: 0, y: 0 }
}

// Only ordinary project tools participate. Keep the existing modal, backdrop,
// Back button and panel body mounted through every placement change.
export function ToolDock({ kind }: { kind: string }) {
  if (!['git', 'github', 'usage', 'preview', 'missions', 'teams', 'attention', 'discover'].includes(kind))
    return null
  // Git and Missions use viewport breakpoints for their two-column layouts.
  const minimum = kind === 'missions' ? 800 : kind === 'git' ? 760 : 480
  return <Controls key={kind} storageKey={'relay:tool-dock:v1:' + kind} minimum={minimum} />
}

function Controls({ storageKey, minimum }: { storageKey: string; minimum: number }) {
  const standard = Math.max(minimum + 80, 680)
  const [saved, setSaved] = useState(() => read(storageKey, standard))
  const [preview, setPreview] = useState<Placement>()
  const bar = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const drag = useRef<Drag | null>(null)
  const [viewport, setViewport] = useState(window.innerWidth)
  const backdrop = 48
  const maximum = viewport - backdrop
  const fits = maximum > minimum
  const placement = preview ?? saved
  const { position, full } = placement
  const mode = full ? 'full' : fits ? position : 'float'
  const floating = mode === 'float'
  const docked = mode === 'left' || mode === 'right'
  const width = clamp(placement.width, minimum, maximum)

  function cancel() {
    drag.current = null
    setPreview(undefined)
  }

  function save(next: Partial<Placement>) {
    cancel()
    const value = { ...saved, ...next }
    setSaved(value)
    try {
      localStorage.setItem(storageKey, JSON.stringify(value))
    } catch {
      // The current tool can still be arranged without browser storage.
    }
  }

  // Store offsets from center so lazy content and transient smaller windows
  // cannot push the grip outside the viewport or overwrite the preferred spot.
  function fit(next: Placement) {
    const rect = bar.current!.parentElement!.getBoundingClientRect()
    const dx = Math.floor((window.innerWidth - rect.width) / 2)
    const dy = Math.floor((window.innerHeight - rect.height) / 2)
    return { ...next, x: clamp(next.x, -dx, dx), y: clamp(next.y, -dy, dy) }
  }

  useLayoutEffect(() => {
    function resize() {
      cancel()
      // Keep focus inside the dialog when a narrow viewport removes the divider or side buttons.
      const willFit = window.innerWidth - backdrop > minimum
      if (fits !== willFit && bar.current?.contains(document.activeElement))
        toggle.current?.focus({ preventScroll: true })
      setViewport(window.innerWidth)
    }
    window.addEventListener('resize', resize)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('resize', resize)
      window.removeEventListener('blur', cancel)
    }
  }, [fits, minimum])

  useLayoutEffect(() => {
    const modal = bar.current!.parentElement!
    if (docked) {
      modal.style.width = width + 'px'
      return () => {
        modal.style.width = ''
      }
    }
    if (!floating) return
    function place() {
      const offset = fit(placement)
      modal.style.left = offset.x + 'px'
      modal.style.top = offset.y + 'px'
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(modal)
    observer.observe(modal.parentElement!)
    return () => {
      observer.disconnect()
      modal.style.left = modal.style.top = ''
    }
  }, [placement, mode, width])

  function adjust(start: Placement, dx: number, dy: number) {
    if (floating) return fit({ ...start, x: start.x + dx, y: start.y + dy })
    return { ...start, width: clamp(start.width + (mode === 'left' ? dx : -dx), minimum, maximum) }
  }

  function delta(event: PointerEvent) {
    const origin = drag.current
    if (origin?.id !== event.pointerId) return
    return adjust(origin.start, event.clientX - origin.x, event.clientY - origin.y)
  }

  const pointer = {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (!event.isPrimary || event.button !== 0 || drag.current) return
      event.currentTarget.setPointerCapture(event.pointerId)
      event.currentTarget.focus({ preventScroll: true })
      const start = floating ? fit(saved) : { ...saved, width }
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, start }
    },
    onPointerMove(event: PointerEvent) {
      if (drag.current?.id === event.pointerId) setPreview(delta(event))
    },
    onPointerUp(event: PointerEvent) {
      const next = delta(event)
      const origin = drag.current?.start
      if (!next || !origin) return
      if (origin.width === next.width && origin.x === next.x && origin.y === next.y) cancel()
      else save(next)
    },
    onLostPointerCapture: cancel,
    onPointerCancel: cancel,
  }

  function reset() {
    save(floating ? { x: 0, y: 0 } : { width: standard })
  }

  function key(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
    if (drag.current) {
      if (event.key !== 'Escape') return
      cancel()
    } else if (event.key === 'Enter') reset()
    else if (docked && (event.key === 'Home' || event.key === 'End')) {
      const target = event.key === 'Home' ? minimum : maximum
      if (width !== target) save({ width: target })
    } else {
      const step = event.shiftKey ? 40 : 10
      const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0
      const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0
      if (!dx && !(floating && dy)) return
      const next = adjust(floating ? fit(saved) : { ...saved, width }, dx, dy)
      if (floating ? next.x !== saved.x || next.y !== saved.y : next.width !== width) save(next)
    }
    event.preventDefault()
    event.stopPropagation()
  }

  const moveHelp = 'Drag or use arrow keys to move. Double-click or press Enter to center.'
  const sizeHelp = 'Drag or use arrow keys to resize. Double-click or press Enter to reset.'
  const expand = full ? 'Restore panel' : 'Full view'
  const Expand = full ? Minimize2 : Maximize2
  return (
    <div ref={bar} className="tool-dock" data-mode={mode} role="group" aria-label="Panel layout">
      {floating ? (
        <div
          className="tool-dock-grip"
          role="group"
          tabIndex={0}
          aria-label="Move panel"
          aria-description={moveHelp}
          title={moveHelp}
          {...pointer}
          onDoubleClick={reset}
          onKeyDown={key}
        >
          <GripVertical size={15} aria-hidden />
          <span>Floating</span>
        </div>
      ) : (
        <span>{full ? 'Full view' : 'Docked ' + mode + ' · ' + width + ' px'}</span>
      )}
      {fits &&
        positions.map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            title={label}
            aria-label={label}
            aria-pressed={id === mode}
            onClick={() => save({ position: id, full: false })}
          >
            <Icon size={15} aria-hidden />
          </button>
        ))}
      <button
        ref={toggle}
        type="button"
        title={expand}
        aria-label={expand}
        onClick={() => save({ full: !full })}
      >
        <Expand size={15} aria-hidden />
      </button>
      {docked && (
        <div
          className="tool-dock-divider"
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="Resize panel"
          aria-description={sizeHelp}
          title={sizeHelp}
          aria-valuemin={minimum}
          aria-valuemax={maximum}
          aria-valuenow={width}
          aria-valuetext={width + ' pixels'}
          {...pointer}
          onDoubleClick={reset}
          onKeyDown={key}
        />
      )}
    </div>
  )
}
