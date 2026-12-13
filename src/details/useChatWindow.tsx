import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { unique } from '../records'
import type { Worker } from '../types'

export const chatPageSize = 60

// Keep the initial tail anchored by ID as snapshots append replies. A deep
// link can reveal a second page around its target without mounting the gap.
export function useChatWindow(
  chat: Worker['chat'],
  find: boolean,
  following: boolean,
  source: Worker['chat'][number] | undefined,
  ...editing: (string | undefined)[]
) {
  const [boundary, setBoundary] = useState(() => chat.at(-chatPageSize)?.id)
  const [older, setOlder] = useState(0)
  const [later, setLater] = useState(0)
  const anchor = useRef<{ row: Element; top: number; forward: boolean }>(null)
  const pageFocus = useRef<HTMLElement>(null)
  const index = useMemo(() => {
    const row = unique(chat, boundary)
    return row ? chat.indexOf(row) : -1
  }, [chat, boundary])
  // Roll the tail forward a page at a time. A reader, focused control,
  // inline editor or Find bookmark must not lose its row to an append.
  const latest = Math.max(0, chat.length - chatPageSize)
  const roll = following && !find && !editing.some(Boolean) && latest - index >= chatPageSize
  const tail = index < 0 || roll ? latest : Math.min(index, latest)
  const first = chat[tail]?.id
  useLayoutEffect(() => {
    if (first !== boundary) setBoundary(first)
    // Once the tail advances, older pages no longer describe the same rows.
    if (roll && !source) setOlder(0)
  }, [first, boundary, roll, source])
  const target = source ? chat.indexOf(source) : -1
  const jump = target >= 0 && target < tail
  const start = Math.max(0, (jump ? target - chatPageSize / 2 : tail) - older)
  const end = jump ? Math.min(tail, target + chatPageSize / 2 + later) : tail
  function expand(button: HTMLButtonElement, forward: boolean) {
    const row = forward ? button.previousElementSibling : button.nextElementSibling
    if (row) anchor.current = { row, top: row.getBoundingClientRect().top, forward }
    if (forward) setLater((n) => n + chatPageSize)
    else setOlder((n) => n + chatPageSize)
  }
  useLayoutEffect(() => {
    const saved = anchor.current
    anchor.current = null
    if (!saved) return
    const body = saved.row.parentElement
    if (!body) return
    body.scrollTop += saved.row.getBoundingClientRect().top - saved.top
    // Don't leave keyboard focus on a button that just moved a page away.
    const row = saved.forward ? saved.row.nextElementSibling : saved.row
    if (row instanceof HTMLElement) {
      if (!row.matches('button')) row.tabIndex = -1
      row.focus({ preventScroll: true })
      pageFocus.current = row
    }
  }, [older, later])
  // ThreadFind searches rendered Markdown. Keep the same keyed rows for
  // its scroll bookmark and never unmount an in-progress inline editor.
  function outsideWindow(id?: string) {
    if (!id) return false
    const i = chat.findIndex((c) => c.id === id)
    return i >= 0 && (i < start || (i >= end && i < tail))
  }
  // Focus Find first and let Escape cancel a pending expansion. On close
  // restore the original window immediately for the scroll bookmark.
  const searching = find && (start > 0 || end < tail)
  const expanded = useDeferredValue(searching)
  if (searching && expanded) return { rows: chat, pending: false, expanded: true }
  if (editing.some(outsideWindow)) return { rows: chat, pending: false }
  return {
    pending: searching,
    pageFocus,
    before: start > 0 && (
      <button type="button" className="rd-btn" onClick={(e) => expand(e.currentTarget, false)}>
        Show older messages ({start} hidden)
      </button>
    ),
    rows: end < tail ? [...chat.slice(start, end), null, ...chat.slice(tail)] : chat.slice(start),
    gap: (
      <button key="gap" type="button" className="rd-btn" onClick={(e) => expand(e.currentTarget, true)}>
        Show later messages ({tail - end} hidden)
      </button>
    ),
  }
}
