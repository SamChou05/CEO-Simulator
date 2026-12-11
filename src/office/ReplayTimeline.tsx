import { completionLabel } from '../messageDelivery'
import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react'
import { ChevronDown, ChevronUp, FileCode2, FileCheck2, ListOrdered, ScrollText, Search } from 'lucide-react'
import { date, time } from '../details/format'
import type { ReplaySteps } from './mapReplayHistory'
import { excerpt, findMessages, MessageFind } from './MessageFind'
import './replay-timeline.css'

type Props = {
  frames: ReplaySteps
  index: number
  seek: (index: number) => void
  freeze: () => void
  receipt: () => void
  find: Ref<() => void>
}

// Limit rendered excerpts to the neighborhood of the cursor. The slider and
// Home/End can still reach the entire scoped history in one step.
const pageSize = 24
export function ReplayTimeline({ frames, index, seek, freeze, receipt, find }: Props) {
  const list = useRef<HTMLOListElement>(null)
  const focus = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [query, setQuery] = useState<string>()
  const term = query?.trim() ?? ''
  const searching = query !== undefined
  const matches = useMemo(() => {
    const messages = findMessages(frames, term, ({ token, message }) => ({ key: token, text: message.text }))
    const seen = new Set(messages.map((hit) => hit.row))
    const paths = findMessages(frames, term, ({ token, files }) => ({ key: token, text: files }))
      .filter((hit) => !seen.has(hit.row))
      .map((hit) => ({ ...hit, file: true }))
    return [...messages, ...paths].sort((a, b) => a.row - b.row)
  }, [frames, term])
  const position = matches.findIndex((hit) => hit.row === index)
  const hit = matches[position]
  const fileHit = hit && 'file' in hit
  function search() {
    freeze()
    if (input.current) {
      input.current.focus()
      input.current.select()
    } else setQuery('')
  }
  useImperativeHandle(find, () => search)
  const restore = useRef(false)
  function closeSearch() {
    restore.current = true
    setQuery(undefined)
  }
  useLayoutEffect(() => {
    if (searching) input.current?.focus()
    else if (restore.current) {
      trigger.current?.focus()
      restore.current = false
    }
  }, [searching])
  // Seek only on new input. A matching arrival or a withdrawn receipt
  // must never silently move Enter to a different exchange.
  useLayoutEffect(() => {
    if (!matches.length || hit) return
    seek((matches.find((m) => m.row > index) ?? matches[0]).row)
  }, [term])
  function navigate(step: number) {
    if (!matches.length) return
    if (step < 0) {
      const at = matches.findIndex((m) => m.row >= index)
      seek(matches[at <= 0 ? matches.length - 1 : at - 1].row)
    } else {
      seek((matches.find((m) => m.row > index) ?? matches[0]).row)
    }
    input.current?.focus({ preventScroll: true })
  }
  const start = Math.max(0, Math.min(index - Math.floor(pageSize / 2), frames.length - pageSize))
  const end = Math.min(start + pageSize, frames.length)
  const current = frames[index]
  function jump(next: number) {
    if (next === index || !frames[next]) return
    focus.current = true
    seek(next)
  }
  useLayoutEffect(() => {
    const el = list.current
    const selected = el?.querySelector<HTMLButtonElement>('[aria-current="step"]')
    if (!el || !selected) return
    if (focus.current) selected.focus({ preventScroll: true })
    focus.current = false
    const row = selected.getBoundingClientRect()
    const bounds = el.getBoundingClientRect()
    if (row.top < bounds.top || row.bottom > bounds.bottom)
      el.scrollTop += row.top - bounds.top - (bounds.height - row.height) / 2
  }, [index, current?.token, start, term])
  return (
    <section
      className="map-inspector replay-timeline"
      aria-label="Message timeline"
      onKeyDown={(event) => {
        if (
          searching &&
          event.key === 'Escape' &&
          !event.nativeEvent.isComposing &&
          !event.defaultPrevented
        ) {
          event.preventDefault()
          closeSearch()
        }
      }}
    >
      {searching ? (
        <MessageFind
          label="Timeline search"
          placeholder="Find in timeline"
          query={query}
          input={input}
          setQuery={setQuery}
          position={position}
          count={matches.length}
          navigate={navigate}
          receipt={() => {
            if (hit) receipt()
          }}
          closeSearch={closeSearch}
          freeze={freeze}
        />
      ) : (
        <div className="mi-head">
          <ListOrdered size={16} aria-hidden />
          <h3>Timeline</h3>
          <b className="mi-count">{frames.length}</b>
          <button
            type="button"
            className="mi-clear"
            ref={trigger}
            aria-label="Find in timeline"
            title="Find a message or file (⌘/Ctrl F)"
            onClick={search}
          >
            <Search size={15} aria-hidden />
          </button>
          {current && (
            <button
              type="button"
              className="timeline-receipt"
              onClick={receipt}
              onFocus={freeze}
              aria-label="Open selected receipt"
            >
              <ScrollText size={14} aria-hidden /> <span>Receipt</span>
            </button>
          )}
        </div>
      )}
      {!frames.length ? (
        <p className="mi-empty">No messages in this view.</p>
      ) : (
        <ol
          className="mi-scroll"
          ref={list}
          onKeyDown={(e) => {
            if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.defaultPrevented) return
            const next =
              e.key === 'ArrowDown'
                ? index + 1
                : e.key === 'ArrowUp'
                  ? index - 1
                  : e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? frames.length - 1
                      : undefined
            if (next === undefined) return
            e.preventDefault()
            jump(next)
          }}
        >
          {start > 0 && (
            <li>
              <button className="timeline-skip" type="button" onClick={() => jump(start - 1)}>
                <ChevronUp size={14} /> {start} earlier
              </button>
            </li>
          )}
          {frames.slice(start, end).map(({ message, token, link, files, check }, offset) => {
            const pos = start + offset
            const active = index === pos
            return (
              <li key={token} aria-posinset={pos + 1} aria-setsize={frames.length}>
                <button
                  type="button"
                  className="timeline-step"
                  aria-current={active ? 'step' : undefined}
                  tabIndex={active || (index === -1 && !pos) ? 0 : -1}
                  onFocus={freeze}
                  onClick={() => jump(pos)}
                >
                  <span className="timeline-number">{pos + 1}</span>
                  <span className="timeline-copy">
                    <span>
                      <bdi>{link.heading}</bdi> <time title={date(message.at)}>{time(message.at)}</time>
                    </span>
                    <span dir="auto">
                      {active && hit && !fileHit ? excerpt(message.text, hit, 9) : message.text}
                    </span>
                    {(files || check) && (
                      <span className="timeline-evidence">
                        {files && (
                          <>
                            <FileCode2 size={13} aria-label="Files" />
                            <bdi dir="ltr">{active && fileHit ? excerpt(files, hit, 9) : files}</bdi>
                          </>
                        )}
                        {check && (
                          <>
                            <FileCheck2 size={13} aria-label="Task check" />
                            <span>{check.status}</span>
                          </>
                        )}
                      </span>
                    )}
                    <small>
                      {!link.byUser && message.completionRule ? completionLabel(message) + ' · ' : ''}
                      {link.state}
                    </small>
                  </span>
                </button>
              </li>
            )
          })}
          {end < frames.length && (
            <li>
              <button type="button" className="timeline-skip" onClick={() => jump(end)}>
                {frames.length - end} later <ChevronDown size={14} />
              </button>
            </li>
          )}
        </ol>
      )}
    </section>
  )
}
