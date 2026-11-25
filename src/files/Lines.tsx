import { useLayoutEffect, useRef, useState } from 'react'
import { filesTarget } from './paneFocus'

// Only Go requests include a range. Find and manual edits keep their own focus.
export type Target = { line: number; from?: number; to?: number; rangeStart?: number }
type Props = {
  lines: string[]
  start: number
  cursor: number
  end: number
  choose: (line: number, extend: boolean) => void
  target?: Target
}

// Only mount the visible rows and a buffer. A newline-only 256 KiB file can
// otherwise produce over a quarter million buttons, even before searching.
const height = 23
const overscan = 16

export default function Lines({ lines, start, end, cursor, choose, target }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const hit = useRef<HTMLElement>(null)
  const destination = useRef<HTMLButtonElement>(null)
  const scrolled = useRef<Target>(undefined)
  const [first, setFirst] = useState(0)
  const [count, setCount] = useState(40)
  const offset = Math.max(0, first - overscan)
  // The modal trap needs a tabbable row even before the scroll event from ArrowDown arrives.
  const [focused, setFocused] = useState(0)
  const mounted = (line: number) => line > offset && line <= first + count + overscan
  const tabLine = mounted(focused) ? focused : cursor > first && cursor <= first + count ? cursor : first + 1

  useLayoutEffect(() => {
    const el = root.current!
    const resize = new ResizeObserver(() => setCount(Math.ceil(el.clientHeight / height)))
    resize.observe(el)
    return () => resize.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!target) return
    const el = root.current!
    if (target.rangeStart) el.scrollLeft = 0
    const top = ((target.rangeStart ?? target.line) - 1) * height
    const bottom = target.line * height
    if (top < el.scrollTop || bottom > el.scrollTop + el.clientHeight) {
      // Reveal both ends when they fit. For longer ranges prioritize the cursor.
      el.scrollTop = Math.max(0, top - el.clientHeight / 3, bottom - el.clientHeight)
      setFirst(Math.floor(el.scrollTop / height))
    }
  }, [target])
  const inView = target && mounted(target.line)
  useLayoutEffect(() => {
    if (!inView || scrolled.current === target) return
    hit.current?.scrollIntoView({ block: 'nearest', inline: 'center' })
    if (destination.current && filesTarget(destination.current))
      destination.current.focus({ preventScroll: true })
    scrolled.current = target
  }, [target, inView])

  return (
    <div
      ref={root}
      className="files-code"
      role="region"
      tabIndex={0}
      aria-label="Source code"
      onScroll={(e) => setFirst(Math.floor(e.currentTarget.scrollTop / height))}
    >
      <div style={{ height: lines.length * height, paddingTop: offset * height }}>
        {lines.slice(offset, first + count + overscan).map((content, index) => {
          const line = offset + index + 1
          const active = target?.line === line && target.from !== undefined
          return (
            <div
              key={line}
              className="files-line"
              data-selected={line >= start && line <= end}
              style={{ height }}
            >
              <button
                ref={target?.rangeStart && target.line === line ? destination : undefined}
                title="Select line or Shift-click to extend"
                aria-label={'Line ' + line}
                aria-pressed={line >= start && line <= end}
                tabIndex={line === tabLine ? 0 : -1}
                onFocus={() => setFocused(line)}
                onBlur={() => setFocused(0)}
                onClick={(e) => choose(line, e.shiftKey)}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
                  e.preventDefault()
                  const row = e.currentTarget.parentElement!
                  const next = e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling
                  next?.querySelector('button')?.focus()
                  if (next && e.shiftKey) choose(line + (e.key === 'ArrowDown' ? 1 : -1), true)
                }}
              >
                {line}
              </button>
              <code>
                {active ? (
                  <>
                    {content.slice(0, target.from)}
                    <mark ref={hit}>{content.slice(target.from, target.to)}</mark>
                    {content.slice(target.to)}
                  </>
                ) : (
                  content
                )}
              </code>
            </div>
          )
        })}
      </div>
    </div>
  )
}
