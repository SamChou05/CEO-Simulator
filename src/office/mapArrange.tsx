import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react'
import { GripVertical } from 'lucide-react'
import type { mapLayout } from './mapLayout'
import { arrangedLayout, moveCard, nudgeCard, positions } from './mapArrangeLayout'
import { mapArrangeKey, readMapArrangement, writeMapArrangement, type MapPosition } from './mapArrangeStore'
import { presetPositions, type Arrangement } from './mapPresets'
import type { Pair } from './connections'
import './mapArrange.css'

type Layout = ReturnType<typeof mapLayout>
type Drag = { id: string; pointer: number; dx: number; dy: number; x: number; y: number }
type GripEvent = PointerEvent<HTMLButtonElement>
type Change = Arrangement | 'move' | 'reset'
type Step = { positions: MapPosition[]; change?: Change }
type History = { steps: Step[]; index: number }

// Keep normalized positions, not viewport pixels or live work. A redo must
// reproduce the chosen pairs even if new messages have since arrived.
function start(positions: MapPosition[]): History {
  return { steps: [{ positions }], index: 0 }
}

function point(event: GripEvent, layout: Layout) {
  // Measure the stage each time in case it scrolls or zooms during a drag.
  const box = event.currentTarget.closest('.team-map-stage')?.getBoundingClientRect()
  if (!box?.width || !box.height) return
  return {
    x: ((event.clientX - box.left) * layout.width) / box.width,
    y: ((event.clientY - box.top) * layout.height) / box.height,
  }
}

export function useMapArrange(visitKey: string, base: Layout, viewport: RefObject<HTMLDivElement | null>) {
  const [{ steps, index }, remember] = useState(() => start([]))
  const saved = steps[index].positions
  const persisted = useRef('[]')
  const publishing = useRef(false)
  const [temporary, setTemporary] = useState(false)
  const [preview, setPreview] = useState<{ board: string; layout: Layout; id: string }>()
  const drag = useRef<Drag | null>(null)
  const shortcutTarget = useRef<HTMLElement | null>(null)
  const current = useMemo(() => arrangedLayout(base, saved), [base, saved])
  const roster = JSON.stringify(base.nodes.map((n) => n.id))
  const board = JSON.stringify([visitKey, base.width, base.height, base.w, base.h, roster])

  // A cycle wider than the phone can otherwise put even the first
  // sender off screen. Reveal the start only when applying or restoring
  // Flow, never on a fresh message, manual move, zoom or viewport resize.
  useLayoutEffect(() => {
    const canvas = viewport.current
    if (!canvas || !current.arranged || !saved[0]?.flow) return
    const scale = canvas.querySelector('.team-map-stage')?.getBoundingClientRect().width
    if (!scale) return
    const first = current.nodes.reduce((a, b) => (a.y < b.y || (a.y === b.y && a.x < b.x) ? a : b))
    const zoom = scale / current.width
    canvas.scrollTop = (first.y - current.h / 2 - 24) * zoom
    canvas.scrollLeft = Math.min(
      (first.x - current.w / 2 - 8) * zoom,
      (canvas.scrollWidth - canvas.clientWidth) / 2,
    )
  }, [saved, viewport])

  function cancel() {
    drag.current = null
    setPreview(undefined)
  }
  useLayoutEffect(cancel, [board])
  useLayoutEffect(() => remember(({ steps, index }) => start(steps[index].positions)), [roster])
  useLayoutEffect(() => {
    if (drag.current && !viewport.current) cancel()
  })
  function replace(positions: MapPosition[]) {
    cancel()
    persisted.current = JSON.stringify(positions)
    remember(start(positions))
    setTemporary(false)
  }
  useLayoutEffect(() => {
    function restore(event?: Event) {
      if (
        event instanceof CustomEvent &&
        (publishing.current || (event.detail && event.detail !== mapArrangeKey(visitKey)))
      )
        return
      try {
        replace(readMapArrangement(visitKey))
      } catch {
        replace([])
      }
    }
    function storage(event: StorageEvent) {
      if (event.key === null || event.key === mapArrangeKey(visitKey)) restore()
    }
    restore()
    window.addEventListener('storage', storage)
    window.addEventListener('relay:map-layout', restore)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('storage', storage)
      window.removeEventListener('relay:map-layout', restore)
      window.removeEventListener('blur', cancel)
    }
  }, [visitKey])

  function commit(next: History) {
    const positions = next.steps[next.index].positions
    try {
      // Another tab may have written a new layout before its storage event
      // reaches this tab. Never undo or redo over that newer arrangement.
      const actual = readMapArrangement(visitKey)
      if (JSON.stringify(actual) !== persisted.current) return replace(actual)
      publishing.current = true
      writeMapArrangement(visitKey, positions)
      persisted.current = JSON.stringify(positions)
      setTemporary(false)
    } catch {
      // The current board can still be arranged without browser storage.
      setTemporary(true)
    } finally {
      publishing.current = false
    }
    remember(next)
  }

  function save(positions: MapPosition[], change: Change) {
    if (JSON.stringify(positions) === JSON.stringify(saved)) return
    // A fresh edit branches from the cursor. Retain at most 32 undo steps.
    const prior = steps.slice(Math.max(0, index - 31), index + 1)
    commit({ steps: [...prior, { positions, change }], index: prior.length })
  }

  function preset(kind: Arrangement, lead: string | undefined, pairs: Pair[]) {
    const next = presetPositions(base, kind, lead, pairs)
    if (next) save(next, kind)
  }
  const last = index > 0 ? steps[index].change : undefined
  const next = steps[index + 1]?.change
  function restoreStep(offset: -1 | 1) {
    if (!drag.current && steps[index + offset]) commit({ steps, index: index + offset })
  }
  useLayoutEffect(() => {
    const target = shortcutTarget.current
    shortcutTarget.current = null
    const canvas = viewport.current
    if (!target || !canvas) return
    // Undo can remove the Reset layout button or a connection badge.
    // Leave focus on the board so Redo remains immediately available.
    if (!target.isConnected && document.activeElement === document.body) canvas.focus({ preventScroll: true })
    else if (target === document.activeElement && target !== canvas && canvas.contains(target))
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [steps, index, viewport])

  function shortcut(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey === event.metaKey ||
      event.key.toLowerCase() !== 'z' ||
      drag.current ||
      !(event.shiftKey ? next : last)
    )
      return
    const target = event.target
    // React events can bubble through portals. Only a focused canvas or
    // board button owns layout shortcuts; never the inspector or a dialog.
    if (
      !(target instanceof HTMLElement) ||
      target !== document.activeElement ||
      !(target instanceof HTMLButtonElement || target === viewport.current) ||
      !event.currentTarget.contains(target) ||
      target.closest('dialog,[role="dialog"],[contenteditable],[inert]') ||
      event.currentTarget.querySelector('dialog[open],[role="dialog"]')
    )
      return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
    shortcutTarget.current = target
    restoreStep(event.shiftKey ? 1 : -1)
  }

  function move(event: GripEvent, finish: boolean) {
    const start = drag.current
    if (!start || start.pointer !== event.pointerId) return
    const pointer = point(event, current)
    if (!pointer) return cancel()
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 3)
      return finish ? cancel() : setPreview(undefined)
    const next = moveCard(current, start.id, { x: pointer.x - start.dx, y: pointer.y - start.dy })
    if (!finish) return setPreview({ board, layout: next, id: start.id })
    cancel()
    if (next !== current) save(positions(next), 'move')
  }

  function grip(id: string, name = id) {
    return (
      <button
        type="button"
        className="map-arrange-grip"
        data-moving={preview?.id === id}
        aria-label={'Move ' + name}
        aria-description="Drag or use the arrow keys. Hold Shift for larger steps or to swap with a blocking card."
        title={'Move ' + name + ' · Drag or use arrow keys'}
        onPointerDown={(event) => {
          if (drag.current || !event.isPrimary || event.button !== 0) return
          const pointer = point(event, current)
          const node = current.nodes.find((n) => n.id === id)
          if (!pointer || !node) return
          event.currentTarget.setPointerCapture(event.pointerId)
          event.currentTarget.focus({ preventScroll: true })
          drag.current = {
            id,
            pointer: event.pointerId,
            dx: pointer.x - node.x,
            dy: pointer.y - node.y,
            x: event.clientX,
            y: event.clientY,
          }
        }}
        onPointerMove={(event) => move(event, false)}
        onPointerUp={(event) => move(event, true)}
        onPointerCancel={cancel}
        onLostPointerCapture={(event) => {
          if (event.pointerId === drag.current?.pointer) cancel()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && drag.current) {
            event.preventDefault()
            return cancel()
          }
          if (event.altKey || event.metaKey || event.ctrlKey || drag.current) return
          const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')
          const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')
          if (!dx && !dy) return
          event.preventDefault()
          event.stopPropagation()
          const next = nudgeCard(current, id, dx, dy, event.shiftKey)
          if (next === current) return
          save(positions(next), 'move')
          const card = event.currentTarget.parentElement
          requestAnimationFrame(() => {
            if (card && viewport.current?.contains(card))
              card.scrollIntoView({ block: 'nearest', inline: 'nearest' })
          })
        }}
      >
        <GripVertical size={15} aria-hidden />
      </button>
    )
  }

  return {
    // A new roster can arrive before the effect that cancels the gesture.
    layout: preview?.board === board ? preview.layout : current,
    moving: preview?.board === board,
    customized: saved.length > 0,
    preset,
    undo: () => restoreStep(-1),
    redo: () => restoreStep(1),
    last,
    next,
    shortcut,
    temporary,
    reset: () => save([], 'reset'),
    grip,
  }
}
