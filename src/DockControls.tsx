import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import {
  GripVertical,
  PanelBottom,
  PanelLeft,
  PanelRight,
  PanelTop,
  PictureInPicture2,
  Pin,
} from 'lucide-react'
import './dock-controls.css'

type Box = { x: number; y: number; width: number; height: number }
export type DockFrame = Box & { floating: boolean }

export function validFrame(value: unknown): value is DockFrame {
  const frame = value as DockFrame | undefined
  return (
    typeof frame?.floating === 'boolean' &&
    Object.keys(frame).every((key) => ['floating', 'x', 'y', 'width', 'height'].includes(key)) &&
    [frame.x, frame.y, frame.width, frame.height].every((n) => Number.isSafeInteger(n) && n >= 0) &&
    frame.width > 0 &&
    frame.height > 0
  )
}

type Props = {
  filesWidth?: number
  end: boolean
  frame?: DockFrame
  save: (end: boolean, frame?: DockFrame) => void
  children?: ReactNode
}
type Drag = { id: number; x: number; y: number; box: Box; resizing: boolean }
type Preview = { box: Box; snap?: boolean }
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(Math.round(n), max))

// Coordinates are relative to the available workspace, excluding the tree and
// open conversation. A smaller viewport must not rewrite the preferred frame.
export function DockControls({ filesWidth, end, frame, save, children }: Props) {
  const bar = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const measureArea = useRef<() => void>(undefined)
  const [preview, setPreview] = useState<Preview>()
  const [area, setArea] = useState<Box>({ x: 0, y: 0, width: 0, height: 0 })
  const files = filesWidth !== undefined
  const name = files ? 'files' : 'pinned chats'
  const startSide = files ? 'left' : 'top'
  const endSide = files ? 'right' : 'bottom'
  const side = end ? endSide : startSide
  const canFloat = area.width >= (files ? 640 : 520) && area.height >= (files ? 510 : 280)
  const floating = canFloat && !!frame?.floating
  const minWidth = files ? 340 : 300
  const maxWidth = Math.min(area.width, files ? 1000 : 900)
  const defaults = {
    width: Math.min(maxWidth, files ? 480 : 540),
    height: files ? Math.min(area.height, 640) : 42,
  }

  function fit(box: Box) {
    const width = clamp(box.width, minWidth, maxWidth)
    const height = files ? clamp(box.height, 460, area.height) : defaults.height
    return { x: clamp(box.x, 0, area.width - width), y: clamp(box.y, 0, area.height - height), width, height }
  }
  const centered = fit({
    ...defaults,
    x: (area.width - defaults.width) / 2,
    y: files ? (area.height - defaults.height) / 2 : 118,
  })
  const box = frame ? fit(frame) : centered
  const visible = preview?.box ?? box

  function cancel() {
    drag.current = null
    setPreview(undefined)
  }

  useLayoutEffect(() => {
    const node = bar.current!
    const main = node.closest('.app')?.querySelector('main')
    if (!main) return
    const pane = node.closest<HTMLElement>('.files-docked')
    const header = main.querySelector(':scope > header')
    const measure = () => {
      const rect = main.getBoundingClientRect()
      const dock = pane?.getBoundingClientRect()
      const x = Math.round(dock?.width ? Math.min(rect.x, dock.x) : rect.x) + 8
      const y = Math.ceil(header?.getBoundingClientRect().bottom ?? rect.y) + 8
      const width = Math.floor(rect.width + (dock?.width ?? 0)) - 16
      const height = Math.floor(rect.bottom) - y - 8
      setArea((old) =>
        old.x === x && old.y === y && old.width === width && old.height === height
          ? old
          : { x, y, width, height },
      )
    }
    measureArea.current = measure
    const observer = new ResizeObserver(measure)
    observer.observe(main)
    if (header) observer.observe(header)
    // Mirroring a dock changes the workspace origin without changing its size.
    const sides = new MutationObserver(measure)
    sides.observe(main.parentElement!, { subtree: true, attributeFilter: ['data-side'] })
    window.addEventListener('resize', measure)
    window.addEventListener('blur', cancel)
    return () => {
      measureArea.current = undefined
      observer.disconnect()
      sides.disconnect()
      window.removeEventListener('resize', measure)
      window.removeEventListener('blur', cancel)
    }
  }, [])
  // The workspace can add or remove a sidebar in the same commit. Waiting
  // for ResizeObserver would paint the old offset for a frame. Pointer
  // previews only move the overlay and don't need a workspace layout read.
  useLayoutEffect(() => {
    if (!preview && (frame?.floating || !area.width)) measureArea.current?.()
  })
  useLayoutEffect(cancel, [area, end, frame?.x, frame?.y, frame?.width, frame?.height, floating])

  // Files is a sibling of its controls inside the existing panel. Position
  // that same panel so a move never remounts the reader or restarts a read.
  useLayoutEffect(() => {
    if (!floating) return
    const node = files ? bar.current!.parentElement! : bar.current!
    node.style.left = area.x + visible.x + 'px'
    node.style.top = area.y + visible.y + 'px'
    node.style.width = visible.width + 'px'
    if (files) node.style.height = visible.height + 'px'
    return () => {
      node.style.left = node.style.top = node.style.width = node.style.height = ''
    }
  }, [floating, files, area, visible.x, visible.y, visible.width, visible.height])

  function dock(next: boolean) {
    save(next, frame && { ...frame, floating: false })
  }
  function float(next: Box) {
    save(end, { ...next, floating: true })
  }

  function pointer(resizing: boolean) {
    function move(event: PointerEvent): Preview | undefined {
      const start = drag.current
      if (start?.id !== event.pointerId) return
      const dx = event.clientX - start.x
      const dy = event.clientY - start.y
      if (Math.hypot(dx, dy) < 4) return
      const origin = start.box
      if (start.resizing)
        return {
          box: fit({ ...origin, width: origin.width + dx, height: origin.height + dy }),
        }
      const axis = files ? event.clientX - area.x : event.clientY - area.y
      const length = files ? area.width : area.height
      return {
        box: fit({ ...origin, x: origin.x + dx, y: origin.y + dy }),
        snap: axis < 24 ? false : axis > length - 24 ? true : undefined,
      }
    }
    return {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        if (!canFloat || drag.current || !event.isPrimary || event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        event.currentTarget.focus({ preventScroll: true })
        const x = event.clientX
        const y = event.clientY
        const rect = bar.current!.getBoundingClientRect()
        // Pull a docked panel out by the grip, keeping it under the pointer.
        const origin = floating
          ? box
          : {
              ...box,
              x: x - area.x - Math.min(x - rect.left, box.width / 2),
              y: y - area.y - (y - rect.top),
            }
        drag.current = { id: event.pointerId, x, y, box: origin, resizing }
      },
      onPointerMove(event: PointerEvent) {
        if (drag.current?.id === event.pointerId) setPreview(move(event))
      },
      onPointerUp(event: PointerEvent) {
        if (drag.current?.id !== event.pointerId) return
        const next = move(event)
        cancel()
        if (next?.snap !== undefined) dock(next.snap)
        else if (next) float(next.box)
      },
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
    }
  }

  function key(event: KeyboardEvent, resizing: boolean) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
    if (drag.current) {
      if (event.key !== 'Escape') return
      cancel()
    } else if (!resizing && (event.key === 'Home' || event.key === 'End')) {
      dock(event.key === 'End')
    } else if (event.key === 'Enter') {
      if (resizing) float(centered)
      else if (floating) dock(end)
      else if (canFloat) float(box)
      else return
    } else {
      const step = event.shiftKey ? 40 : 10
      const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0
      const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0
      if (!canFloat || (!dx && !dy) || (resizing && !files && dy)) return
      float(
        fit(
          resizing
            ? { ...box, width: box.width + dx, height: box.height + dy }
            : { ...box, x: box.x + dx, y: box.y + dy },
        ),
      )
    }
    event.preventDefault()
    event.stopPropagation()
  }

  const snap = preview?.snap
  const moveHelp =
    'Drag to an edge to dock. Use arrows to move, Home or End to dock, Enter to switch. Escape cancels a drag.'
  const resizeHelp = 'Drag or use arrows to resize. Double-click or press Enter to reset.'
  const action = (floating ? 'Dock ' : 'Move ') + name + (files ? ' ' : ' to ')
  const choices = [
    [startSide, action + startSide, files ? PanelLeft : PanelTop],
    ['float', 'Float ' + name, PictureInPicture2],
    [endSide, action + endSide, files ? PanelRight : PanelBottom],
  ] as const
  const mode = floating ? 'float' : side
  const dimensions = floating ? visible.width + ' × ' + visible.height : filesWidth + ' px'
  return (
    <div
      ref={bar}
      className={'dock-controls ' + (files ? 'files-bar' : 'pins-bar')}
      data-side={side}
      data-floating={floating}
    >
      <div
        className="dock-grip"
        role="group"
        tabIndex={canFloat ? 0 : undefined}
        aria-label={'Move ' + name}
        aria-description={canFloat ? moveHelp : undefined}
        title={canFloat ? moveHelp : undefined}
        onKeyDown={(event) => key(event, false)}
        {...pointer(false)}
      >
        {canFloat && <GripVertical size={14} aria-hidden />}
        {!files && <Pin size={13} aria-hidden />}
        <span>{files ? (floating ? 'Floating' : 'Docked ' + side) + ' · ' + dimensions : 'Pinned'}</span>
      </div>
      {children}
      <div className="dock-actions" role="group" aria-label={files ? 'Files layout' : 'Pinned chats layout'}>
        {choices.map(([id, label, Icon]) =>
          !canFloat && (id === 'float' || id === side) ? null : (
            <button
              key={id}
              type="button"
              aria-pressed={canFloat ? mode === id : undefined}
              aria-label={label}
              title={label}
              onClick={() => {
                if (mode !== id) id === 'float' ? float(box) : dock(id === endSide)
              }}
            >
              <Icon size={15} aria-hidden />
            </button>
          ),
        )}
      </div>
      {floating && (
        <div
          className="dock-resize"
          role="separator"
          tabIndex={0}
          aria-label={'Resize ' + name}
          aria-description={resizeHelp}
          title={resizeHelp}
          aria-orientation="vertical"
          aria-valuemin={minWidth}
          aria-valuemax={maxWidth}
          aria-valuenow={visible.width}
          aria-valuetext={visible.width + (files ? ' by ' + visible.height : '') + ' pixels'}
          onKeyDown={(event) => key(event, true)}
          onDoubleClick={() => float(centered)}
          {...pointer(true)}
        />
      )}
      {preview && (!floating || snap !== undefined) && (
        <div
          className="dock-preview"
          aria-hidden
          data-edge={snap === undefined ? undefined : snap ? endSide : startSide}
          style={{
            left: area.x + (snap === undefined ? visible.x : files && snap ? area.width - filesWidth : 0),
            top:
              snap !== undefined && files
                ? 8
                : area.y + (snap === undefined ? visible.y : snap ? area.height - box.height : 0),
            width: snap === undefined ? visible.width : (filesWidth ?? area.width),
            height: snap !== undefined && files ? 'calc(100dvh - 16px)' : visible.height,
          }}
        >
          <span>{snap === undefined ? 'Float' : 'Dock ' + (snap ? endSide : startSide)}</span>
        </div>
      )}
    </div>
  )
}
