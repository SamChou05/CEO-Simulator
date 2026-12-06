import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { read } from '../preferences'
import { usePanel } from './context'
import type { FindPages } from './useChatWindow'
import './thread-find.css'

type Body = RefObject<HTMLDivElement | null>
type Match = { row: HTMLElement; field: HTMLElement; offset: number; length: number }

// Search rendered messages and event output, never drafts or raw planner JSON.
// One stop per item. Keep references only for the duration of this scan.
function matches(body: HTMLElement, query: string) {
  const hits: Match[] = []
  if (!query) return hits
  const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
  for (const row of body.querySelectorAll<HTMLElement>('[data-find-row]')) {
    for (const field of row.querySelectorAll<HTMLElement>('[data-find-text],:scope > .rd-md')) {
      const match = literal.exec(field.textContent || '')
      if (!match) continue
      hits.push({ row, field, offset: match.index, length: match[0].length })
      break
    }
  }
  return hits
}

// A phrase can span several Markdown nodes. A Range keeps selection,
// copying and the React-owned content untouched while the reply streams.
function locate({ field, offset, length }: Match) {
  const nodes = document.createTreeWalker(field, NodeFilter.SHOW_TEXT)
  const range = new Range()
  let end = offset + length
  for (let node = nodes.nextNode() as Text | null; node; node = nodes.nextNode() as Text | null) {
    if (offset >= 0 && offset < node.length) range.setStart(node, offset)
    if (end <= node.length) {
      range.setEnd(node, end)
      return range
    }
    offset -= node.length
    end -= node.length
  }
}

function show(body: HTMLElement, hit: Match, range: Range | undefined) {
  const rect = range?.getBoundingClientRect() ?? hit.field.getBoundingClientRect()
  const box = body.getBoundingClientRect()
  body.scrollTop += rect.top - box.top - (body.clientHeight - rect.height) / 2
  const code = range?.startContainer.parentElement?.closest('pre')
  if (code) code.scrollLeft += rect.left - code.getBoundingClientRect().left - 16
}

function FindBar({
  area,
  label,
  close,
  pending,
  reveal,
}: {
  area: Body
  label: string
  close: () => void
  pending: boolean
  reveal?: FindPages
}) {
  const { p, foreground } = usePanel()
  const field = useRef<HTMLInputElement>(null)
  const requested = useRef<HTMLElement>(null)
  const active = useRef<{ hit: Match; release: () => void } | null>(null)
  const marked = useRef<Range | undefined>(undefined)
  const [count, setCount] = useState<string | null>('')

  // The CSS registry belongs to the whole document. Each visible Find bar
  // owns only its current range, even when both chats have a match.
  function highlight(range?: Range) {
    if (!CSS.highlights) return
    const marks = CSS.highlights.get('thread-find')
    if (marked.current) marks?.delete(marked.current)
    if (range) {
      if (marks) marks.add(range)
      else CSS.highlights.set('thread-find', new Highlight(range))
    } else if (!marks?.size) CSS.highlights.delete('thread-find')
    marked.current = range
  }

  function clear() {
    active.current?.release()
    active.current = null
    highlight()
  }

  function update(step = 0, fresh = false) {
    const body = area.current
    if (pending || !body) return
    const query = field.current?.value || ''
    const hits = matches(body, query)
    const current = requested.current ?? active.current?.hit.row
    requested.current = null
    const anchor = hits.findIndex((v) => v.row === current)
    const index = anchor < 0 ? 0 : (anchor + step + hits.length) % hits.length
    const hit = hits[index]
    setCount(!query ? '' : hit ? index + 1 + ' of ' + hits.length : null)
    const changed =
      hit?.field !== active.current?.hit.field ||
      ((fresh || !!step) && !!hit?.field.closest('details:not([open])'))
    if (changed || !hit) clear()
    if (!hit) return
    // Keep the keyed row as our anchor, then rescan its live fields after
    // promotion. Hidden ranges have no geometry and cannot be scrolled to.
    const hidden = hit.row.dataset.findHidden
    if (hidden && reveal) {
      requested.current = hit.row
      // A streaming change can move the current match while a reader
      // is using an action in the old page. Keep that control mounted.
      const focused = document.activeElement
      const keep = body.contains(focused)
      // Expanding removes the gap buttons. Escape should still return the
      // reader to the original position if a snapshot retires their gap.
      if (keep && focused?.hasAttribute('data-find-gap')) field.current?.focus({ preventScroll: true })
      reveal.show(keep ? null : hidden)
      return
    }
    const range = locate(hit)
    if (changed) {
      const code = range?.startContainer.parentElement?.closest('pre')
      const left = code?.scrollLeft
      const detail = hit.field.closest('details:not([open])') as HTMLDetailsElement | null
      if (detail) detail.open = true
      hit.row.classList.add('rd-find-hit')
      active.current = {
        hit,
        release() {
          hit.row.classList.remove('rd-find-hit')
          if (detail) detail.open = false
          if (code && left !== undefined) code.scrollLeft = left
        },
      }
    }
    highlight(range)
    if (fresh || changed || step) show(body, hit, range)
  }

  useLayoutEffect(() => {
    if (foreground !== false) update(0, !!requested.current)
    else highlight()
  }, [p, foreground, pending, reveal])
  useLayoutEffect(() => () => clear(), [])

  return (
    <div className="rd-find rd-inline" role="search" aria-label={label}>
      <input
        autoFocus
        ref={field}
        className="rd-fill"
        aria-label={label}
        placeholder={label}
        onChange={() => update(0, true)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          e.preventDefault()
          update(e.shiftKey ? -1 : 1)
        }}
      />
      <span className="rd-muted" role="status" title="Matching items">
        {pending ? 'Loading…' : (count ?? 'No matches')}
      </span>
      <button
        className="rd-icon"
        title="Previous match (Shift + Enter)"
        aria-label="Previous match"
        disabled={pending || !count}
        onClick={() => update(-1)}
      >
        <ChevronUp size={16} />
      </button>
      <button
        className="rd-icon"
        title="Next match (Enter)"
        aria-label="Next match"
        disabled={pending || !count}
        onClick={() => update(1)}
      >
        <ChevronDown size={16} />
      </button>
      <button className="rd-icon" title="Close find (Esc)" aria-label="Close find" onClick={close}>
        <X size={15} />
      </button>
    </div>
  )
}

export function bookmark(el: HTMLElement, tab: string, pinned: boolean) {
  const top = el.scrollTop
  const y = el.getBoundingClientRect().top
  const rows = () =>
    Array.from(
      el.querySelectorAll<HTMLElement>(tab === 'Messages' ? '[data-thread-receipt]' : '[data-find-row]'),
    )
  const anchor = rows().find((item) => item.getBoundingClientRect().bottom > y)
  const offset = anchor ? anchor.getBoundingClientRect().top - y : 0
  return () => {
    if (tab === 'Chat' && pinned) el.scrollTop = el.scrollHeight
    else if (anchor) {
      // Filtering a thread's mailbox can temporarily remove the reading anchor.
      const restored = el.contains(anchor)
        ? anchor
        : tab === 'Messages' &&
          rows().find((row) => row.dataset.threadReceipt === anchor.dataset.threadReceipt)
      if (restored)
        el.scrollTop += restored.getBoundingClientRect().top - el.getBoundingClientRect().top - offset
      else el.scrollTop = top
    } else el.scrollTop = top
  }
}

export function useThreadFind(
  tab: string,
  area: Body,
  composer: RefObject<HTMLTextAreaElement | null>,
  pinned: RefObject<boolean>,
) {
  const { foreground } = usePanel()
  const [session, setSession] = useState('')
  const toggle = useRef<HTMLButtonElement>(null)
  const restore = useRef<(() => void) | null>(null)
  const available = tab === 'Chat' || tab === 'Activity' || tab === 'Messages'
  const active = available && session === tab
  const label = 'Find in ' + tab.toLowerCase()
  function start() {
    if (!area.current) return
    if (active) {
      const field = area.current.closest('.rd')?.querySelector<HTMLInputElement>('.rd-find input')
      field?.select()
      field?.scrollIntoView({ block: 'nearest' })
      return
    }
    restore.current = bookmark(area.current, tab, pinned.current)
    setSession(tab)
  }
  function dismiss() {
    restore.current = null
    setSession('')
  }
  const close = () => setSession('')

  useLayoutEffect(() => {
    if (session && session !== tab) dismiss()
    else if (!session && restore.current) {
      restore.current()
      restore.current = null
      const target = composer.current ?? toggle.current
      target?.focus({ preventScroll: true })
    }
  }, [session, tab])

  useLayoutEffect(() => {
    const host =
      area.current?.closest<HTMLElement>('[data-split-chat]') ??
      area.current?.closest<HTMLElement>('[role="dialog"]') ??
      area.current?.closest<HTMLElement>('.rd')
    if (!host || !available || foreground === false) return
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.repeat) return
      if (e.key === 'Escape' && active) {
        e.preventDefault()
        close()
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        const prefs = read<{ keys?: Record<string, string> }>('relay:prefs', {})
        if (Object.values(prefs?.keys ?? {}).includes('mod+f')) return
        e.preventDefault()
        start()
      }
    }
    host.addEventListener('keydown', key)
    return () => host.removeEventListener('keydown', key)
  }, [available, foreground, session, tab])

  return {
    active,
    close,
    dismiss,
    button: available && (
      <button
        ref={toggle}
        className="rd-icon"
        aria-label={label}
        title={label + ' (Ctrl or ⌘ + F)'}
        aria-expanded={active}
        onClick={active ? close : start}
      >
        <Search size={17} />
      </button>
    ),
    bar: (pending: boolean, reveal?: FindPages) =>
      active &&
      tab !== 'Messages' && (
        <FindBar area={area} label={label} close={close} pending={pending} reveal={reveal} />
      ),
  }
}
