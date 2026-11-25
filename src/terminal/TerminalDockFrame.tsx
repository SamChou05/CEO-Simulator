import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { terminalHeight, useTerminalDock } from './terminalDock'

type Drag = { id: number; y: number; size: number }

export function TerminalDock({ children }: { children: ReactNode }) {
  const { height, change } = useTerminalDock()
  const contentId = useId()
  const dock = useRef<HTMLElement>(null)
  const drag = useRef<Drag | null>(null)
  const [preview, setPreview] = useState<number>()
  const [room, setRoom] = useState(() => window.innerHeight - 70)
  const { min } = terminalHeight
  const max = Math.max(min, Math.min(terminalHeight.max, Math.floor(room * 0.62), room - 240))
  const fit = (value: number) => Math.max(min, Math.min(max, Math.round(value)))
  const size = fit(preview ?? height ?? Math.min(340, room * 0.4))
  function cancel() {
    drag.current = null
    setPreview(undefined)
  }

  useLayoutEffect(() => {
    const node = dock.current!
    const desk = node.parentElement?.querySelector<HTMLElement>(':scope > .desk-space')
    const measure = () => {
      // The workspace header can gain rows as review prompts appear. Only
      // divide the space actually available to the map and terminal.
      const space = desk ? desk.offsetHeight + node.offsetHeight : window.innerHeight - 70
      if (space > 0) setRoom(space)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(desk ?? document.documentElement)
    window.addEventListener('blur', cancel)
    return () => {
      observer.disconnect()
      window.removeEventListener('blur', cancel)
    }
  }, [])
  useLayoutEffect(cancel, [height, room])
  return (
    <section
      className="relay-terminal terminal-dock"
      aria-label="Terminal"
      ref={dock}
      style={{ height: size }}
      aria-description="Press Shift+Escape to leave terminal input and focus Close terminal."
    >
      <div
        className="term-divider"
        role="separator"
        aria-controls={contentId}
        aria-label="Resize terminal"
        aria-description="Drag or use the up and down arrows. Double-click or press Enter to reset."
        aria-orientation="horizontal"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={size}
        aria-valuetext={size + ' pixels'}
        title="Resize terminal · Double-click to reset"
        tabIndex={0}
        data-dragging={preview !== undefined}
        onPointerDown={(event) => {
          if (drag.current || !event.isPrimary || event.button !== 0) return
          event.currentTarget.setPointerCapture(event.pointerId)
          event.currentTarget.focus({ preventScroll: true })
          drag.current = { id: event.pointerId, y: event.clientY, size }
          setPreview(size)
        }}
        onPointerMove={(event) => {
          const start = drag.current
          if (start?.id !== event.pointerId) return
          setPreview(fit(start.size + start.y - event.clientY))
        }}
        onPointerUp={(event) => {
          const start = drag.current
          if (start?.id !== event.pointerId) return
          const next = fit(start.size + start.y - event.clientY)
          cancel()
          if (next !== start.size) change({ height: next })
        }}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onDoubleClick={() => change({ height: undefined })}
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return
          const step = event.shiftKey ? 40 : 10
          if (drag.current) {
            if (event.key !== 'Escape') return
            cancel()
          } else if (event.key === 'Enter') change({ height: undefined })
          else {
            const next = {
              ArrowUp: size + step,
              ArrowDown: size - step,
              Home: min,
              End: max,
            }[event.key]
            if (typeof next !== 'number') return
            if (fit(next) !== size) change({ height: fit(next) })
          }
          event.stopPropagation()
          event.preventDefault()
        }}
      />
      <div id={contentId} className="term-dock-content">
        {children}
      </div>
    </section>
  )
}
