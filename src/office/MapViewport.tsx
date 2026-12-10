import { useEffectEvent, useLayoutEffect, useRef, useState, type RefObject, type ReactNode } from 'react'
import { Maximize, Minus, Plus } from 'lucide-react'
import { isMac } from '../preferences'
import type { Worker } from '../types'
import type { mapLayout } from './mapLayout'
import { MapOverview } from './MapOverview'
import { mapZoomKey, readMapZoom, writeMapZoom, type MapZoom } from './mapZoomStore'

type Size = { width: number; height: number }
type View = RefObject<HTMLDivElement | null>
type Pan = { id: number; x: number; y: number; left: number; top: number }
const wheelHint = (isMac ? 'Option' : 'Alt') + ' + scroll to zoom at the pointer'

function load(visitKey: string) {
  try {
    return readMapZoom(visitKey)
  } catch {
    return 100
  }
}

export function useMapZoom(
  visitKey: string,
  viewport: View,
  size: Size,
  layout: ReturnType<typeof mapLayout>,
  replay = false,
  workers?: Worker[],
  selected?: string,
  pairOnly = false,
  group?: ReadonlySet<string>,
  initialGroupZoom: MapZoom = 100,
) {
  const [saved, setZoom] = useState<MapZoom>(() => load(visitKey))
  // A message can cross the entire board. Temporarily fit both endpoints
  // during playback without replacing a saved zoom or pan position.
  const [temporary, setTemporary] = useState<MapZoom>('fit')
  useLayoutEffect(() => setTemporary('fit'), [replay, pairOnly])
  const [groupZoom, setGroupZoom] = useState<MapZoom>(100)
  const groupPan = useRef<{ left: number; top: number } | null>(null)
  function beforeGroup() {
    const el = viewport.current
    if (el) groupPan.current = { left: el.scrollLeft, top: el.scrollTop }
  }
  useLayoutEffect(() => {
    if (group) {
      setGroupZoom(initialGroupZoom)
      viewport.current?.scrollTo(0, 0)
    }
  }, [group, viewport, initialGroupZoom])
  const zoom = replay ? temporary : group ? groupZoom : saved
  const cursor = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const prior = useRef<{ left: number; top: number; selected?: string } | null>(null)
  function beforeFit() {
    const el = viewport.current
    if (el) prior.current = { left: el.scrollLeft, top: el.scrollTop, selected }
  }
  function restorePan() {
    const el = viewport.current
    const at = cursor.current
    cursor.current = null
    if (replay) return true
    if (el && at) {
      // The pointer takes priority over revealing an already selected agent.
      // Native scrolling clamps the result at the edges of the board.
      el.scrollTo(at.x * scale - at.left, at.y * scale - at.top)
      return true
    }
    const point = !group && groupPan.current ? { ...groupPan.current, selected: undefined } : prior.current
    // The replay toolbar and timeline may resize the canvas. Let its
    // observer measure the restored viewport before scrolling it back.
    if (point && el && (size.width !== el.clientWidth || size.height !== el.clientHeight)) return true
    prior.current = null
    if (!group) groupPan.current = null
    if (!el || !point || point.selected !== selected) return false
    el.scrollTo(point.left, point.top)
    return true
  }
  const anchor = useRef<{ x: number; y: number } | null>(null)
  const fit = zoom === 'fit'
  const scale = fit
    ? size.width && size.height
      ? Math.min(size.width / layout.width, size.height / layout.height, 1)
      : 1
    : zoom / 100
  const percent = Math.round(100 * scale)

  useLayoutEffect(() => {
    const key = mapZoomKey(visitKey)
    function restore(event?: Event) {
      if (event instanceof StorageEvent && event.key && event.key !== key) return
      if (event instanceof CustomEvent && event.detail !== key) return
      setZoom(load(visitKey))
    }
    restore()
    window.addEventListener('storage', restore)
    window.addEventListener('relay:map-zoom', restore)
    return () => {
      window.removeEventListener('storage', restore)
      window.removeEventListener('relay:map-zoom', restore)
    }
  }, [visitKey])

  // Keep the center of the visible area in place when changing scale.
  useLayoutEffect(() => {
    const point = anchor.current
    const el = viewport.current
    anchor.current = null
    if (!point || !el) return
    el.scrollLeft = el.scrollWidth * point.x - el.clientWidth / 2
    el.scrollTop = el.scrollHeight * point.y - el.clientHeight / 2
  }, [zoom, viewport, visitKey])

  function change(next: MapZoom, pointer?: WheelEvent) {
    if (next === zoom) return
    const el = viewport.current
    const frame = pointer && el?.firstElementChild?.getBoundingClientRect()
    if (el && pointer && frame) {
      // Fit can leave a centered frame with margins on either axis.
      const rect = el.getBoundingClientRect()
      cursor.current = {
        x: (pointer.clientX - frame.left) / scale,
        y: (pointer.clientY - frame.top) / scale,
        left: pointer.clientX - rect.left,
        top: pointer.clientY - rect.top,
      }
    } else if (el)
      anchor.current = {
        x: (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth,
        y: (el.scrollTop + el.clientHeight / 2) / el.scrollHeight,
      }
    if (replay) return setTemporary(next)
    if (group) return setGroupZoom(next)
    try {
      writeMapZoom(visitKey, next)
    } catch {
      setZoom(next)
    }
  }
  function adjust(direction: 1 | -1, pointer?: WheelEvent) {
    if (direction === -1 && percent <= 20) return
    change(Math.min(200, Math.max(20, percent + 10 * direction)), pointer)
  }
  const closer = () => adjust(1)
  const farther = () => adjust(-1)
  const reset = () => change(100)
  const fitAll = () => change(fit ? 100 : 'fit')

  const overflow = Math.max(layout.width * scale - size.width, layout.height * scale - size.height)
  // A native disabled button loses focus when a keyboard user reaches
  // either limit. Keep that focus while skipping it on subsequent Tabs.
  const step = (limit: boolean, move: () => void) =>
    limit ? { 'aria-disabled': true, tabIndex: -1 } : { onClick: move }
  const controls = (
    <div className="map-zoom" role="group" aria-label="Map zoom" aria-description={wheelHint}>
      <button
        type="button"
        title={'Zoom out · ' + wheelHint}
        aria-label="Zoom out"
        {...step(percent <= 20, farther)}
      >
        <Minus size={14} aria-hidden />
      </button>
      <button
        type="button"
        className="map-zoom-value"
        title={'Reset zoom · ' + wheelHint}
        aria-label="Reset zoom"
        aria-description={'Current zoom ' + percent + '%'}
        onClick={reset}
      >
        {percent || '<1'}%
      </button>
      <button
        type="button"
        title={'Zoom in · ' + wheelHint}
        aria-label="Zoom in"
        {...step(percent >= 200, closer)}
      >
        <Plus size={14} aria-hidden />
      </button>
      <button type="button" title="Fit to view" aria-label="Fit to view" aria-pressed={fit} onClick={fitAll}>
        <Maximize size={14} aria-hidden />
      </button>
      {!replay && size.width >= 620 && size.height >= 235 && overflow >= 32 && (
        <MapOverview
          key={visitKey}
          viewport={viewport}
          layout={layout}
          workers={workers}
          selected={selected}
        />
      )}
    </div>
  )
  const pannable = overflow > 0.5
  return {
    scale,
    controls,
    wheel: replay ? undefined : adjust,
    closer,
    farther,
    fitAll,
    reset,
    pannable,
    beforeFit,
    restorePan,
    beforeGroup,
    groupZoom,
  }
}

function background(target: EventTarget) {
  return target instanceof Element && target.matches('.team-map-viewport, .team-map-frame, .team-map-stage')
}

type Props = {
  viewport: View
  zoom: ReturnType<typeof useMapZoom>
  layout: Size
  clear: () => void
  children: ReactNode
}

// The scrollable frame has the *scaled* dimensions. Clipping the unscaled
// layout box prevents blank scroll ranges at small zoom levels. Keep one
// coordinate system inside for the cards, connectors and drag preview.
export function MapViewport({ viewport, zoom, layout, clear, children }: Props) {
  const pan = useRef<Pan | null>(null)
  const panned = useRef(false)
  const adjust = useEffectEvent((event: WheelEvent) => zoom.wheel?.(event.deltaY < 0 ? 1 : -1, event))
  const enabled = !!zoom.wheel
  useLayoutEffect(() => {
    const el = viewport.current
    if (!el || !enabled) return
    // React's delegated wheel listener is passive. Cancel only this canvas
    // gesture, leaving ordinary scroll, pinch and browser zoom alone.
    let delta = 0
    let last = 0
    function wheel(event: WheelEvent) {
      if (
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.defaultPrevented ||
        !event.cancelable ||
        !event.deltaY ||
        Math.abs(event.deltaX) >= Math.abs(event.deltaY)
      ) {
        delta = 0
        return
      }
      event.preventDefault()
      if (event.buttons || pan.current || el?.matches(':active')) return
      // Small pixel events belong to one trackpad gesture. A new gesture or
      // direction should not inherit the previous gesture's unspent motion.
      if (event.timeStamp - last > 180 || delta * event.deltaY < 0) delta = 0
      last = event.timeStamp
      delta += event.deltaY
      if (event.deltaMode === WheelEvent.DOM_DELTA_PIXEL && Math.abs(delta) < 40) return
      delta = 0
      adjust(event)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [viewport, enabled])
  const width = layout.width * zoom.scale
  const height = layout.height * zoom.scale
  return (
    <div
      className="team-map-viewport"
      ref={viewport}
      data-pannable={zoom.pannable}
      tabIndex={0}
      role="region"
      aria-label="Map canvas"
      aria-description={
        'Drag the background or use arrow keys to pan. Plus and minus zoom. F fits the team and 0 resets zoom.' +
        (enabled ? ' ' + wheelHint + '.' : '')
      }
      onFocus={(event) => {
        // At high zoom the browser may consider a sliver of a card visible.
        // Keep the whole keyboard target in view without shifting pointer drags.
        if (event.target !== event.currentTarget && event.target.matches(':focus-visible'))
          event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }}
      onPointerDown={(event) => {
        panned.current = false
        if (
          !background(event.target) ||
          event.pointerType === 'touch' ||
          event.button !== 0 ||
          !event.isPrimary
        )
          return
        const el = event.currentTarget
        if (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth) return
        el.setPointerCapture(event.pointerId)
        pan.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          left: el.scrollLeft,
          top: el.scrollTop,
        }
      }}
      onPointerMove={(event) => {
        const start = pan.current
        if (!start || event.pointerId !== start.id) return
        const dx = event.clientX - start.x,
          dy = event.clientY - start.y
        if (!panned.current && Math.hypot(dx, dy) < 4) return
        panned.current = true
        event.currentTarget.scrollTo(start.left - dx, start.top - dy)
      }}
      onLostPointerCapture={(event) => {
        if (event.pointerId === pan.current?.id) pan.current = null
      }}
      onClick={(event) => {
        if (background(event.target) && !panned.current) clear()
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.altKey || event.metaKey || event.ctrlKey) return
        switch (event.key.toLowerCase()) {
          case '+':
          case '=':
            zoom.closer()
            break
          case '-':
            zoom.farther()
            break
          case '0':
            zoom.reset()
            break
          case 'f':
            if (!event.repeat) zoom.fitAll()
            break
          default:
            return
        }
        event.preventDefault()
      }}
    >
      <div className="team-map-frame" style={{ width, height }}>
        <div
          className="team-map-stage"
          style={{ width: layout.width, height: layout.height, transform: 'scale(' + zoom.scale + ')' }}
        >
          {children}
        </div>
      </div>
    </div>
  )
}
