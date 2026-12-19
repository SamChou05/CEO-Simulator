import { useId, useLayoutEffect, useRef, useState } from 'react'
import { PanelBottom, PanelLeft, PanelRight } from 'lucide-react'
import { useMapAppearance } from './MapAppearance'
import { inspectorLimits } from './mapAppearanceStore'

const drawerAt = 895
// A replay can have a toolbar, scrubber, task filter and receipt above the
// canvas. Leave room for all four before allowing the drawer underneath it.
const boardHeight = 255
const icons = { bottom: PanelBottom, left: PanelLeft, right: PanelRight }
type Drag = { id: number; origin: number; size: number }

// Narrow maps have a per-visit drawer. Resizing the window must not change the
// user's desktop dock, visibility or preferred dimensions.
export function useInspectorDock(
  active: boolean,
  visitKey: string,
  expanded: boolean,
  expand: (value: boolean) => void,
  replay = false,
) {
  const root = useRef<HTMLElement>(null)
  const panelId = useId()
  const { look, change } = useMapAppearance()
  const [bounds, setBounds] = useState({ width: 0, height: 0 })
  const drag = useRef<Drag | null>(null)
  const [preview, setPreview] = useState<number>()
  const wide = bounds.width >= drawerAt
  const preferred = wide ? (look.dock ?? 'right') : 'bottom'
  const short =
    bounds.height < inspectorLimits.height[0] + boardHeight && bounds.width >= inspectorLimits.width[0] + 320
  const dock = short && preferred === 'bottom' ? 'right' : preferred
  const bottom = dock === 'bottom'
  // A replay can use the same area as the inspector without overwriting
  // the user's normal Connections preference or the selected mobile drawer.
  const [timeline, setTimeline] = useState<boolean>()
  const visible = replay && timeline !== undefined ? timeline : wide ? !look.collapsed : expanded
  useLayoutEffect(() => setTimeline(undefined), [replay, wide])
  const Icon = icons[dock]

  const [min, limit] = bottom ? inspectorLimits.height : inspectorLimits.width
  const available = bottom
    ? Math.min(Math.round(bounds.height * 0.55), bounds.height - boardHeight)
    : bounds.width - 560
  const max = Math.max(min, Math.min(limit, available))
  const fit = (n: number) => Math.min(max, Math.max(min, Math.round(n)))
  const automatic = bottom ? Math.min(290, bounds.height * 0.36) : Math.min(330, bounds.width * 0.27)
  const pref = bottom ? 'inspectorHeight' : 'inspectorWidth'
  const size = fit(preview ?? (wide && look[pref] !== undefined ? look[pref] : automatic))
  const direction = dock === 'left' ? 1 : -1
  const axis = bottom ? 'clientY' : 'clientX'

  function cancel() {
    drag.current = null
    setPreview(undefined)
  }
  useLayoutEffect(() => {
    const board = root.current
    if (!board) return
    const measure = () => {
      const width = board.clientWidth,
        height = board.clientHeight
      setBounds((old) => (old.width === width && old.height === height ? old : { width, height }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(board)
    window.addEventListener('blur', cancel)
    return () => {
      observer.disconnect()
      window.removeEventListener('blur', cancel)
    }
  }, [active])
  useLayoutEffect(cancel, [active, visitKey, bounds, look, visible])

  function toggle() {
    if (replay) return setTimeline(!visible)
    if (!wide) return expand(!expanded)
    if (visible) expand(false)
    change({ collapsed: visible })
  }
  function reveal() {
    if (look.collapsed && (root.current?.clientWidth ?? 0) >= drawerAt) change({ collapsed: false })
    expand(true)
  }
  function resize(next?: number) {
    const value = next === undefined ? undefined : fit(next)
    if (value === undefined || value !== size) change({ [pref]: value })
  }
  const name = replay ? 'timeline' : 'connections'
  const label = (visible ? 'Hide ' : 'Show ') + name
  const toggleButton = (
    <button
      type="button"
      className="team-map-more"
      title={label}
      aria-label={label}
      aria-expanded={visible}
      aria-controls={panelId}
      onClick={toggle}
    >
      <Icon size={17} aria-hidden />
    </button>
  )
  const divider = wide && visible && max > min && (
    <div
      className="map-inspector-divider"
      role="separator"
      tabIndex={0}
      aria-label={'Resize ' + name}
      aria-description="Drag or use the arrow keys. Double-click or press Enter to reset."
      aria-orientation={bottom ? 'horizontal' : 'vertical'}
      aria-controls={panelId}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      aria-valuetext={size + ' pixels'}
      title={'Resize ' + name + ' · Double-click to reset'}
      data-dragging={preview !== undefined}
      onPointerDown={(event) => {
        if (drag.current || !event.isPrimary || event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        event.currentTarget.focus({ preventScroll: true })
        drag.current = { id: event.pointerId, origin: event[axis], size }
      }}
      onPointerMove={(event) => {
        const start = drag.current
        if (start?.id !== event.pointerId) return
        setPreview(fit(start.size + direction * (event[axis] - start.origin)))
      }}
      onPointerUp={(event) => {
        const start = drag.current
        if (start?.id !== event.pointerId) return
        const next = fit(start.size + direction * (event[axis] - start.origin))
        cancel()
        if (next !== start.size) change({ [pref]: next })
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onDoubleClick={() => resize()}
      onKeyDown={(event) => {
        if (drag.current) {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            cancel()
          }
          return
        }
        if (event.ctrlKey || event.metaKey || event.altKey) return
        const delta =
          Number(event.key === (bottom ? 'ArrowDown' : 'ArrowRight')) -
          Number(event.key === (bottom ? 'ArrowUp' : 'ArrowLeft'))
        if (delta) resize(size + direction * delta * (event.shiftKey ? 40 : 10))
        else if (event.key === 'Home') resize(min)
        else if (event.key === 'End') resize(max)
        else if (event.key === 'Enter') resize()
        else return
        event.preventDefault()
        event.stopPropagation()
      }}
    />
  )
  return {
    root,
    wide,
    dock,
    visible,
    toggleButton,
    panelId,
    divider,
    reveal,
    showTimeline: () => setTimeline(true),
    dimensions: bottom ? { height: size } : { width: size },
  }
}
