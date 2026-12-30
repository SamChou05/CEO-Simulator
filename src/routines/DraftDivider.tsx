import { useLayoutEffect, useRef, useState } from 'react'
import { GripVertical } from 'lucide-react'

const key = 'relay:draft-split'
const min = 30
const max = 70

function preference() {
  try {
    const value = Number(localStorage.getItem(key))
    if (value >= min && value <= max) return value
  } catch {}
  return 50
}

export function DraftDivider() {
  const handle = useRef<HTMLDivElement>(null)
  const drag = useRef<number | undefined>(undefined)
  const [ratio, set] = useState(preference)
  const [limit, clamp] = useState(min)
  const position = Math.min(100 - limit, Math.max(ratio, limit))
  function move(value: number, remember = true) {
    const next = Math.max(limit, Math.min(100 - limit, Math.round(value)))
    set(next)
    if (remember)
      try {
        localStorage.setItem(key, String(next))
      } catch {}
  }
  useLayoutEffect(() => {
    const grip = handle.current!
    const container = grip.parentElement!
    const observer = new ResizeObserver(() => {
      const width = container.clientWidth - grip.offsetWidth
      clamp(width > 0 ? Math.min(50, Math.max(min, Math.ceil(32000 / width))) : 50)
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const pair = handle.current!.parentElement!
    pair.style.setProperty('--conversation-width', position + 'fr')
    pair.style.setProperty('--draft-width', 100 - position + 'fr')
    return () => {
      pair.style.removeProperty('--conversation-width')
      pair.style.removeProperty('--draft-width')
    }
  }, [position])
  return (
    <div
      role="separator"
      ref={handle}
      className="draft-divider"
      tabIndex={0}
      aria-label="Resize conversation and draft"
      aria-orientation="vertical"
      aria-valuenow={position}
      aria-valuemin={limit}
      aria-valuemax={100 - limit}
      aria-valuetext={'Conversation ' + position + '%, draft ' + (100 - position) + '%'}
      title="Drag to resize · Double-click to reset"
      onKeyDown={(event) => {
        const step = event.shiftKey ? 10 : 2
        const targets: Record<string, number> = {
          ArrowLeft: position - step,
          ArrowRight: position + step,
          Home: limit,
          End: 100 - limit,
          Enter: 50,
        }
        if (Object.hasOwn(targets, event.key)) {
          event.preventDefault()
          move(targets[event.key])
        }
      }}
      onDoubleClick={() => move(50)}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return
        drag.current = event.pointerId
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (drag.current !== event.pointerId) return
        const grip = event.currentTarget
        const bounds = grip.parentElement!.getBoundingClientRect()
        move(
          (100 * (event.clientX - bounds.left - grip.offsetWidth / 2)) / (bounds.width - grip.offsetWidth),
          false,
        )
      }}
      onLostPointerCapture={(event) => {
        if (drag.current !== event.pointerId) return
        drag.current = undefined
        move(position)
      }}
    >
      <GripVertical size={15} />
    </div>
  )
}
