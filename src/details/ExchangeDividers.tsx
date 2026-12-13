import { useLayoutEffect, useRef, useState } from 'react'
import { useLocalText } from '../localDrafts'

const minimum = 280
const chatFloor = 368
type Drag = { pointer: number; x: number; start: number; container: number }

// Both handles size one grid column. Keep transient pointer updates here
// so neither conversation nor the receipt list rerenders on every move.
export function ExchangeDividers({ controls, dismiss }: { controls: string; dismiss: () => void }) {
  const { text, setText } = useLocalText('relay:split-exchange-width:v1')
  const frame = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | undefined>(undefined)
  const [space, measure] = useState(0)
  const [draft, preview] = useState<number>()
  useLayoutEffect(() => {
    const row = frame.current?.parentElement
    if (!row) return
    const resize = () => {
      if (!row.clientWidth) return
      if (drag.current && drag.current.container !== row.clientWidth) {
        drag.current = undefined
        preview(undefined)
      }
      measure(row.clientWidth)
    }
    const observer = new ResizeObserver(resize)
    resize()
    observer.observe(row)
    return () => observer.disconnect()
  }, [])
  const maximum = Math.max(minimum, space - 2 * chatFloor)
  const limit = (n: number) => Math.min(maximum, Math.max(minimum, Math.round(n)))
  const automatic = Math.min(360, Math.max(308, space * 0.27))
  const saved = Number(text)
  const value = limit(draft ?? (/^\d{3}$/.test(text) && saved >= minimum ? saved : automatic))
  // Reaching an edge in a smaller window needn't overwrite a wider preference.
  function stepBy(delta: number) {
    const next = limit(value + delta)
    if (next !== value) setText(String(next))
  }

  function handle(side: 'left' | 'right') {
    // A one-pixel move of the centered pane's edge changes its width by two.
    const direction = side === 'left' ? -1 : 1
    const at = (start: Drag, x: number) => limit(start.start + 2 * direction * (x - start.x))
    return (
      <div
        className="split-chat-divider"
        role="separator"
        tabIndex={0}
        aria-label={'Resize Exchange from ' + side}
        aria-controls={controls}
        aria-orientation="vertical"
        aria-valuemin={minimum}
        aria-valuemax={maximum}
        aria-valuenow={value}
        aria-valuetext={value + ' pixels wide'}
        aria-description="Left and right move this edge. Hold Shift for larger steps. Enter resets the width."
        title="Drag to resize Exchange. Double-click to reset."
        onDoubleClick={() => setText('')}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          const step = direction * (event.shiftKey ? 64 : 16)
          switch (event.key) {
            case 'ArrowLeft':
              stepBy(-step)
              break
            case 'ArrowRight':
              stepBy(step)
              break
            case 'Home':
              setText(String(minimum))
              break
            case 'End':
              setText(String(maximum))
              break
            case 'Enter':
              setText('')
              break
            case 'Escape':
              if (!drag.current) dismiss()
              break
            default:
              return
          }
          event.preventDefault()
          drag.current = undefined
          preview(undefined)
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary || drag.current) return
          event.preventDefault()
          event.currentTarget.focus({ preventScroll: true })
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { pointer: event.pointerId, start: value, x: event.clientX, container: space }
        }}
        onPointerMove={(event) => {
          const start = drag.current
          if (start?.pointer === event.pointerId) preview(at(start, event.clientX))
        }}
        onPointerUp={(event) => {
          const start = drag.current
          if (start?.pointer !== event.pointerId) return
          const width = at(start, event.clientX)
          if (width !== start.start) setText(String(width))
          drag.current = undefined
          preview(undefined)
        }}
        onLostPointerCapture={(event) => {
          if (drag.current?.pointer !== event.pointerId) return
          drag.current = undefined
          preview(undefined)
        }}
      />
    )
  }
  return (
    <div ref={frame} className="split-exchange-dividers" style={{ width: value }}>
      {handle('left')}
      {handle('right')}
    </div>
  )
}
