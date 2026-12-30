import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { History, Search, Trash2, X } from 'lucide-react'
import type { Entry } from './model'
import './entry-history.css'

type Props = {
  entries: Entry[]
  active: boolean
  currentId?: string
  disabled: boolean
  notice?: { text: string; error?: boolean }
  open: (entry: Entry) => void
  remove: (entry: Entry) => void
  actions: (entry: Entry) => ReactNode
  resetKey?: string
}

type Snippet = { before: string; match: string; after: string }
type HistoryRow = { entry: Entry; snippet?: Snippet }

const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const singleLine = (value: string) => value.trim().replace(/\s+/g, ' ')
const searchLimit = 256
const snippetLimit = 132

function excerpt(text: string, match: RegExpExecArray | null): Snippet | undefined {
  if (!text) return
  const index = match?.index ?? 0
  let start = text.length <= snippetLimit ? 0 : Math.max(0, index - 32)
  if (start > 0 && text[start - 1] !== ' ') {
    const boundary = text.indexOf(' ', start)
    if (boundary >= 0 && boundary < index) start = boundary + 1
  }
  let end = Math.min(text.length, start + snippetLimit)
  // Keep a clipped excerpt from splitting a Unicode surrogate pair.
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text.charAt(start))) start--
  if (/[\uDC00-\uDFFF]/.test(text.charAt(end))) end++
  const matchEnd = Math.min(end, index + (match?.[0].length ?? 0))
  return {
    before: (start > 0 ? '…' : '') + text.slice(start, index),
    match: text.slice(index, matchEnd),
    after: text.slice(matchEnd, end) + (end < text.length ? '…' : ''),
  }
}

export default function EntryHistory({
  entries,
  active,
  currentId,
  disabled,
  notice,
  open,
  remove,
  actions,
  resetKey,
}: Props) {
  const id = useId()
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const term = singleLine(query.slice(0, searchLimit))
  const rows = useMemo<HistoryRow[]>(() => {
    if (!term) return entries.map((entry) => ({ entry }))
    const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
    return entries.flatMap((entry) => {
      const output = singleLine(entry.output)
      const match = pattern.exec(output)
      if (!match && !pattern.test(singleLine(entry.title))) return []
      return [{ entry, snippet: excerpt(output, match) }]
    })
  }, [entries, term])

  useEffect(() => setQuery(''), [resetKey])

  useEffect(() => {
    if (!active) return
    function find(event: KeyboardEvent) {
      const input = search.current
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.altKey ||
        event.shiftKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== 'f' ||
        !input?.getClientRects().length ||
        input.closest('[hidden], [inert]') ||
        getComputedStyle(input).visibility !== 'visible' ||
        document.querySelector('dialog[open]') ||
        input.closest('.desk-stage')?.querySelector('.desk-builder:not([hidden])')?.getClientRects().length
      )
        return
      event.preventDefault()
      input.focus()
      input.select()
    }
    window.addEventListener('keydown', find)
    return () => window.removeEventListener('keydown', find)
  }, [active])

  return (
    <section
      className="routine-history"
      aria-labelledby={id + '-history'}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !query || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        setQuery('')
      }}
    >
      <h2 id={id + '-history'}>
        <History size={17} aria-hidden="true" /> History
      </h2>
      {!!entries.length && (
        <div className="routine-history-search">
          <Search size={15} aria-hidden="true" />
          <input
            ref={search}
            type="search"
            aria-label="Search history"
            aria-keyshortcuts="Meta+F Control+F"
            placeholder="Search history"
            maxLength={searchLimit}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button
              className="icon-btn routine-history-clear"
              type="button"
              aria-label="Clear search"
              title="Clear search"
              onClick={() => {
                setQuery('')
                search.current?.focus()
              }}
            >
              <X size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {term && rows.length > 0 && (
        <p className="routine-history-count" role="status">
          {rows.length === 1 ? '1 match' : `${rows.length} matches`}
        </p>
      )}
      {rows.length > 0 ? (
        <ul>
          {rows.map(({ entry, snippet }) => {
            const date = new Date(entry.createdAt)
            const description = snippet ? id + '-' + entry.id : undefined
            return (
              <li key={entry.id}>
                <button
                  className="routine-open"
                  type="button"
                  aria-label={'Open ' + entry.title}
                  aria-describedby={description}
                  aria-current={entry.id === currentId ? 'true' : undefined}
                  disabled={disabled}
                  onClick={() => open(entry)}
                >
                  <strong>{entry.title}</strong>
                  <time dateTime={date.toISOString()}>{dates.format(date)}</time>
                  {snippet && (
                    <span className="routine-history-snippet" id={description} dir="auto">
                      {snippet.before}
                      {snippet.match && <mark>{snippet.match}</mark>}
                      {snippet.after}
                    </span>
                  )}
                </button>
                {actions(entry)}
                <button
                  className="btn routine-remove"
                  type="button"
                  aria-label={'Remove ' + entry.title}
                  disabled={disabled}
                  onClick={() => remove(entry)}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </li>
            )
          })}
        </ul>
      ) : entries.length ? (
        <p className="routine-empty" role="status">
          No saved entries match your search.
        </p>
      ) : (
        <p className="routine-empty">Saved entries will appear here.</p>
      )}
      {notice && (
        <p className="routine-message" role={notice.error ? 'alert' : 'status'}>
          {notice.text}
        </p>
      )}
    </section>
  )
}
