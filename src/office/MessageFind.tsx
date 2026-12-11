import type { RefObject } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import './message-find.css'

export type Hit = { key: string; row: number; offset: number; length: number }

// Count matching receipts, not repeated words in a single dispatch. Search
// literal text before trimming previews, including reports longer than 800 chars.
export function findMessages<Row>(
  rows: Row[],
  query: string,
  read: (row: Row) => { key: string; text: string },
) {
  const hits: Hit[] = []
  if (query) {
    const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
    rows.forEach((item, row) => {
      const { key, text } = read(item)
      if (typeof text !== 'string') return
      const match = literal.exec(text)
      if (match) hits.push({ key, row, offset: match.index, length: match[0].length })
    })
  }
  return hits
}

export function excerpt(text: string, hit?: Hit, before = 90) {
  if (!hit) return text.length > 800 ? text.slice(0, 800) + '…' : text
  const { offset, length } = hit
  // Keep a short opening word intact. Never split a surrogate pair at
  // either edge of a clipped report.
  let start = Math.max(0, offset - before)
  if (start < 7) start = 0
  else {
    const breakAt = text.slice(start - 6, start).search(/\s\S*$/)
    if (breakAt >= 0) start -= 5 - breakAt
    else if (/[\uDC00-\uDFFF]/.test(text[start])) start--
  }
  let end = offset + length + 140
  if (/[\uDC00-\uDFFF]/.test(text[end] ?? '')) end++
  return (
    <>
      {start > 0 && '…'}
      {text.slice(start, offset)}
      <mark>{text.slice(offset, offset + length)}</mark>
      {text.slice(offset + length, end)}
      {text.length > end && '…'}
    </>
  )
}

type Props = {
  label: string
  placeholder: string
  input: RefObject<HTMLInputElement | null>
  query: string
  setQuery: (text: string) => void
  position: number
  count: number
  navigate: (step: number) => void
  receipt: () => void
  closeSearch: () => void
  freeze?: () => void
}

export function MessageFind({
  label,
  placeholder,
  input,
  query,
  setQuery,
  position,
  count,
  navigate,
  receipt,
  closeSearch,
  freeze,
}: Props) {
  const term = query.trim()
  return (
    <div className="pair-find" role="search" aria-label={label}>
      <input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        ref={input}
        value={query}
        maxLength={4096}
        onFocus={freeze}
        autoComplete="off"
        aria-description="Use up and down arrows to move between messages. Enter opens the receipt. Escape closes search."
        onChange={(event) => {
          setQuery(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            navigate(event.key === 'ArrowUp' ? -1 : 1)
          } else if (event.key === 'Enter') {
            event.preventDefault()
            if (!event.repeat) receipt()
          }
        }}
      />
      <span role="status" aria-atomic="true">
        {term && (!count ? 'No matches' : position < 0 ? count + ' found' : position + 1 + ' / ' + count)}
      </span>
      <button
        type="button"
        title="Previous match (↑)"
        aria-label="Previous match"
        disabled={!count}
        onClick={() => navigate(-1)}
      >
        <ChevronUp size={16} aria-hidden />
      </button>
      <button
        type="button"
        title="Next match (↓)"
        aria-label="Next match"
        disabled={!count}
        onClick={() => navigate(1)}
      >
        <ChevronDown size={16} aria-hidden />
      </button>
      <button type="button" title="Close search (Esc)" aria-label="Close search" onClick={closeSearch}>
        <X size={15} aria-hidden />
      </button>
    </div>
  )
}
