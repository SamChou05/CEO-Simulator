import { useLayoutEffect, useRef, useState } from 'react'

export type Target = { line: number; from?: number; to?: number }
type Props = {
  lines: string[]
  start: number
  end: number
  choose: (line: number, extend: boolean) => void
  target?: Target
}

// Only mount the visible rows and a buffer. A newline-only 256 KiB file can
// otherwise produce over a quarter million buttons, even before searching.
const height = 23
const overscan = 16

export default function Lines({ lines, start, end, choose, target }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const hit = useRef<HTMLElement>(null)
  const scrolled = useRef<Target>(undefined)
  const [first, setFirst] = useState(0)
  const [count, setCount] = useState(40)
  const offset = Math.max(0, first - overscan)
  const tabLine = start > first && start <= first + count ? start : first + 1

  useLayoutEffect(() => {
    const el = root.current!
    const resize = new ResizeObserver(() => setCount(Math.ceil(el.clientHeight / height)))
    resize.observe(el)
    return () => resize.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!target) return
    const el = root.current!
    const top = (target.line - 1) * height
    if (top < el.scrollTop || top + height > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, top - el.clientHeight / 3)
      setFirst(Math.floor(el.scrollTop / height))
    }
  }, [target])
  const inView = target && target.line > offset && target.line <= first + count + overscan
  useLayoutEffect(() => {
    if (inView && hit.current && scrolled.current !== target) {
      hit.current.scrollIntoView({ block: 'nearest', inline: 'center' })
      scrolled.current = target
    }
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
                title="Select line or Shift-click to extend"
                aria-label={'Line ' + line}
                aria-pressed={line >= start && line <= end}
                tabIndex={line === tabLine ? 0 : -1}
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
