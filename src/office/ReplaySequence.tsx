import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Ref } from 'react'
import { ChevronLeft, ChevronRight, ScrollText } from 'lucide-react'
import { timestamp } from '../../server/attempt-evidence.mjs'
import { agentTag, type DisplayWorker } from '../agentLabel'
import { Avatar } from '../Avatar'
import { completionLabel } from '../messageDelivery'
import { chatClock } from '../details/format'
import { uniqueById } from '../records'
import type { Project } from '../types'
import { useMapLook } from './MapAppearance'
import { senderColors, useMapAccents } from './mapAccents'
import { colors } from './Routes'
import type { Frames } from './mapReplayHistory'
import './replay-sequence.css'

type Props = {
  p: Project
  frames: Frames
  index: number
  seek: (index: number) => void
  activeStep: Ref<HTMLButtonElement>
  freeze: () => void
  receipt: () => void
}

const header = 56
const step = 86
const buffer = 8

// Follow the order of first appearance. A new exchange can add columns at the
// end, but a reply never swaps two people or moves an earlier arrow.
function lanes(p: Project, frames: Frames) {
  const roster = new Map(uniqueById(p.workers).map((w) => [w.id, w]))
  const columns = new Map<string, number>()
  for (const { link } of frames) {
    if (!columns.has(link.a)) columns.set(link.a, columns.size)
    if (!columns.has(link.b)) columns.set(link.b, columns.size)
  }
  return { columns, people: Array.from(columns.keys(), (id) => roster.get(id)!) }
}

function summary({ link, message }: Frames[number]) {
  const kind = link.reply
    ? message.kind === 'handoff'
      ? 'Handoff · Reply'
      : 'Reply'
    : !link.byUser && message.completionRule
      ? completionLabel(message)
      : message.kind === 'question'
        ? 'Question'
        : message.kind === 'handoff'
          ? 'Handoff'
          : 'Message'
  return [link.byUser && 'You', kind, link.receipt?.text].filter(Boolean).join(' · ')
}

const gapUnits = [
  [86400000, 'day', 'd'],
  [3600000, 'hour', 'h'],
  [60000, 'minute', 'm'],
  [1000, 'second', 's'],
  [1, 'millisecond', 'ms'],
] as const

function sendGap(previous: number | undefined, current: number) {
  if (previous === undefined || !timestamp(previous) || !timestamp(current) || current < previous) return
  const ms = current - previous
  const [scale, unit, suffix] = gapUnits.find(([size]) => ms >= size) ?? gapUnits[3]
  const amount = Math.round((ms / scale) * 10) / 10
  return {
    label: '+' + amount + suffix,
    description: `${amount} ${unit}${amount === 1 ? '' : 's'} since previous visible send`,
  }
}

export function ReplaySequence({ p, frames, index, seek, freeze, receipt, activeStep }: Props) {
  const viewport = useRef<HTMLElement>(null)
  // A refreshed history can remove the focused row or its receipt button.
  // Keep the diagram's keyboard controls reachable without choosing another receipt.
  const retainFocus = useCallback((row: HTMLLIElement | null) => {
    if (!row) return
    return () => {
      if (row.contains(document.activeElement)) viewport.current?.focus({ preventScroll: true })
    }
  }, [])
  const focus = useRef(false)
  const { messageColor, avatars } = useMapLook()
  const accents = useMapAccents()
  const clock = useMemo(chatClock, [])
  const { columns, people } = useMemo(() => lanes(p, frames), [p.workers, frames])
  const [size, resize] = useState({ width: 0, height: 0 })
  const [{ first, left }, scroll] = useState({ first: 0, left: 0 })
  useLayoutEffect(() => {
    const el = viewport.current!
    const measure = () => resize({ width: el.clientWidth, height: el.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const rail = size.width < 485 ? 52 : 68
  const lane = Math.max(size.width < 485 ? 94 : 132, (size.width - rail) / Math.max(people.length, 1))
  const width = lane * people.length + rail
  const available = size.width - rail
  const startX = left + rail
  const endX = left + size.width
  const center = (id: string) => rail + (columns.get(id)! + 0.5) * lane
  const selected = frames[index]
  const from = selected ? center(selected.link.a) : 0
  const to = selected ? center(selected.link.b) : 0
  const start = Math.max(0, first - buffer)
  const end = Math.min(frames.length, first + Math.ceil(size.height / step) + buffer)
  // Keep the keyboard target mounted even when somebody scrolls far away
  // from the active row. Only the visible rows and a small buffer need DOM.
  const positions = Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i)
  const anchor = selected ? index : 0
  if (frames[anchor] && (anchor < start || anchor >= end))
    positions.splice(anchor < start ? 0 : positions.length, 0, anchor)
  useLayoutEffect(() => {
    const el = viewport.current
    if (!el || !selected) return
    const y = index * step
    const room = size.height - header
    if (y < el.scrollTop || y + step > el.scrollTop + room)
      el.scrollTop = Math.max(0, y - Math.max(0, (room - step) / 2))
    reveal(el)
    if (focus.current)
      el.querySelector<HTMLButtonElement>('[aria-current=step]')?.focus({ preventScroll: true })
    focus.current = false
  }, [index, selected?.token, size, from, to])
  function reveal(el: HTMLElement) {
    const lo = Math.min(from, to) - 32
    const hi = Math.max(from, to) + 32
    if (lo < el.scrollLeft + rail || hi > el.scrollLeft + size.width)
      el.scrollLeft = (lo + hi - size.width - rail) / 2
  }
  function jump(next: number) {
    if (!frames[next] || next === index) return
    focus.current = true
    seek(next)
  }
  return (
    <section
      className="replay-sequence"
      aria-label="Message sequence"
      ref={viewport}
      tabIndex={-1}
      style={
        {
          '--lane': lane + 'px',
          '--rail': rail + 'px',
          '--step': step + 'px',
          '--heading': header + 'px',
        } as CSSProperties
      }
      onScroll={(event) =>
        scroll({
          first: Math.floor(event.currentTarget.scrollTop / step),
          left: event.currentTarget.scrollLeft,
        })
      }
      onWheel={freeze}
      onPointerDown={freeze}
      onKeyDown={(e) => {
        if (
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          e.shiftKey ||
          e.defaultPrevented ||
          e.nativeEvent.isComposing
        )
          return
        const stride = Math.max(1, Math.floor((size.height - header) / step))
        const next =
          e.key === 'ArrowDown'
            ? index + 1
            : e.key === 'ArrowUp'
              ? index - 1
              : e.key === 'End'
                ? frames.length - 1
                : e.key === 'Home'
                  ? 0
                  : e.key === 'PageDown'
                    ? Math.min(frames.length - 1, index + stride)
                    : e.key === 'PageUp'
                      ? Math.max(0, index - stride)
                      : undefined
        if (next === undefined) return
        e.preventDefault()
        jump(next)
      }}
    >
      {frames.length ? (
        <div className="sequence-content" style={{ width }}>
          <div className="sequence-head">
            <span className="sequence-rail" aria-hidden>
              Step
            </span>
            {people.map((w: DisplayWorker) => {
              const tag = w[agentTag]
              return (
                <div
                  key={w.id}
                  className="sequence-person"
                  data-current={w.id === selected?.link.a || w.id === selected?.link.b}
                  title={w.name}
                >
                  {avatars && <Avatar skin={w.skin} size={24} />}
                  <span>
                    <bdi>{tag?.name ?? w.name}</bdi>
                    {tag && <span className="map-card-id">{tag.tag}</span>}
                  </span>
                </div>
              )
            })}
          </div>
          <ol style={{ height: frames.length * step }}>
            {positions.map((pos) => {
              const frame = frames[pos]
              const { link, message, token } = frame
              const state = link.receipt?.state
              const a = center(link.a),
                b = center(link.b)
              const current = index === pos
              const time = clock(message.at)
              const gap = sendGap(frames[pos - 1]?.message.at, message.at)
              const caption = summary(frame)
              const body = typeof message.text === 'string' ? message.text : ''
              const sender = messageColor === 'sender' && accents.sender(link.a)
              const tone = sender
                ? senderColors[sender]
                : messageColor === 'theme'
                  ? 'var(--accent)'
                  : colors[link.kind]
              const span = Math.abs(a - b)
              // A narrow viewport may miss one or both ends of the exchange.
              // Keep a named route in view even when its columns are off screen.
              const before = Math.min(a, b) < startX + 10
              const after = Math.max(a, b) > endX - 10
              const clipped = before || after
              const compact = Math.min(
                clipped ? Infinity : span + lane - 14,
                Math.max(100, available - 12),
                580,
              )
              const mid = clipped ? (startX + endX) / 2 : (a + b) / 2
              const x = Math.max(startX + 6, Math.min(endX - 6 - compact, mid - compact / 2))
              return (
                <li
                  key={token}
                  ref={retainFocus}
                  aria-posinset={pos + 1}
                  aria-setsize={frames.length}
                  style={{ top: pos * step, '--stroke': tone } as CSSProperties}
                  data-current={current}
                >
                  <button
                    type="button"
                    className="sequence-row"
                    ref={current ? activeStep : undefined}
                    onFocus={freeze}
                    onClick={() => (current && viewport.current ? reveal(viewport.current) : jump(pos))}
                    aria-current={current ? 'step' : undefined}
                    tabIndex={anchor === pos ? 0 : -1}
                    aria-label={[
                      pos + 1,
                      link.heading,
                      caption,
                      time.title,
                      gap?.description,
                      body.slice(0, 180),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    title={[link.heading, link.state, time.title, gap?.description]
                      .filter(Boolean)
                      .join(' · ')}
                  >
                    <span className="sequence-rail">
                      {pos + 1}
                      <time>{time.label}</time>
                      {gap && <span className="sequence-gap">{gap.label}</span>}
                    </span>
                    <span
                      aria-hidden
                      className="sequence-arrow"
                      data-state={state}
                      data-reverse={a > b}
                      style={{ left: Math.min(a, b), width: span }}
                    />
                    <span className="sequence-copy" style={{ width: compact, left: x }}>
                      <strong>
                        {clipped && (
                          <span className="sequence-route">
                            {before && <ChevronLeft size={14} />}
                            <bdi>{link.heading}</bdi>
                            {after && <ChevronRight size={14} />}
                          </span>
                        )}
                        <span>{caption}</span>
                      </strong>
                      <bdi dir="auto">{body.slice(0, 320)}</bdi>
                    </span>
                  </button>
                  {current && (
                    <button
                      className="sequence-receipt"
                      type="button"
                      title="Open receipt"
                      aria-label={'Open receipt for step ' + (pos + 1)}
                      onFocus={freeze}
                      onClick={receipt}
                    >
                      <ScrollText size={15} />
                    </button>
                  )}
                </li>
              )
            })}
          </ol>
        </div>
      ) : (
        <p className="mi-empty">No messages in this view.</p>
      )}
    </section>
  )
}
