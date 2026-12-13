import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useLocalText } from '../localDrafts'

type Drag = { pointer: number; x: number; start: number }
type Side = { dock: 'left' | 'right'; controls: string; dismiss: () => void }
export const exchangeWidthKey = 'relay:split-exchange-width:v1'

// A single moving edge controls either the two-chat ratio or the width of a
// side panel. The centered Exchange has two edges that move symmetrically.
function useDivider(space: number, side?: Side) {
  const { text, setText } = useLocalText(side ? exchangeWidthKey : 'relay:split-chats:v1')
  const saved = Number(text)
  const min = side ? 280 : Math.min(50, Math.max(30, Math.ceil(36800 / space)))
  const max = side ? Math.max(min, space - 2 * 368) : 100 - min
  const automatic = side ? Math.min(360, Math.max(308, space * 0.27)) : 50
  const valid = side ? /^\d{3}$/.test(text) && saved >= min : saved >= 30 && saved <= 70
  const limit = (n: number) => Math.max(min, Math.min(max, Math.round(n)))
  const [draft, preview] = useState<number>()
  const drag = useRef<Drag | undefined>(undefined)
  const value = limit(draft ?? (valid ? saved : automatic))
  const direction = side?.dock === 'right' ? -1 : 1
  const edge = direction === 1 ? 'right' : 'left'
  function at(start: Drag, x: number) {
    return limit(start.start + (x - start.x) * (side ? direction : 100 / space))
  }
  function cancel() {
    drag.current = undefined
    preview(undefined)
  }
  useLayoutEffect(cancel, [space, direction])
  function save(next: number) {
    const size = limit(next)
    if (size !== value) setText(String(size))
  }
  const reset = () => setText(side ? '' : '50')
  const divider = (
    <div
      role="separator"
      className="split-chat-divider"
      tabIndex={0}
      aria-label={side ? 'Resize Exchange from ' + edge : 'Resize chats'}
      aria-controls={side?.controls}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={value + (side ? ' pixels wide' : '% left')}
      aria-orientation="vertical"
      aria-description="Left and right move this edge. Hold Shift for larger steps. Enter resets the width."
      title={
        side ? 'Drag to resize Exchange. Double-click to reset.' : 'Drag to resize. Double-click to center.'
      }
      onDoubleClick={reset}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        const delta = side ? direction * (event.shiftKey ? 64 : 16) : event.shiftKey ? 10 : 2
        switch (event.key) {
          case 'ArrowLeft':
            save(value - delta)
            break
          case 'ArrowRight':
            save(value + delta)
            break
          case 'Home':
            setText(String(min))
            break
          case 'End':
            setText(String(max))
            break
          case 'Enter':
            reset()
            break
          case 'Escape':
            if (!drag.current && !side) return
            if (!drag.current) side?.dismiss()
            break
          default:
            return
        }
        event.preventDefault()
        cancel()
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary || drag.current) return
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { pointer: event.pointerId, start: value, x: event.clientX }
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
        cancel()
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointer === event.pointerId) cancel()
      }}
    />
  )
  return { value, divider }
}

export function useChatDivider(ref: RefObject<HTMLDivElement | null>) {
  const [space, measure] = useState(0)
  useLayoutEffect(() => {
    const box = ref.current
    if (!box) return
    const resize = () => {
      if (box.clientWidth) measure(box.clientWidth)
    }
    const observer = new ResizeObserver(resize)
    resize()
    observer.observe(box)
    return () => observer.disconnect()
  }, [ref])
  return { space, ...useDivider(space) }
}

// Keep pointer previews local to this grid cell, outside both chat renders.
export function SideDivider({ space, ...side }: Side & { space: number }) {
  const { value, divider } = useDivider(space, side)
  return (
    <div className="split-exchange-dividers" style={{ width: value }}>
      {divider}
    </div>
  )
}
