import { useRef, useState, type FormEvent, type RefObject } from 'react'
import { CaseSensitive, LoaderCircle, Search, TriangleAlert, X } from 'lucide-react'
import type { Action } from '../types'
import './search.css'

export type SearchHit = {
  path: string
  line: number
  column: number
  snippet: string
  from: number
  to: number
}
type Results = {
  matches: SearchHit[]
  scanned: number
  skipped: number
  partial: boolean
  reasons: string[]
}
type Props = {
  act: Action
  worker: string
  field: RefObject<HTMLInputElement | null>
  selected?: SearchHit
  choose: (item: SearchHit) => void
}

// Keep the match visible on narrow screens without splitting surrogate pairs.
function Snippet({ hit }: { hit: SearchHit }) {
  const before = Array.from(hit.snippet.slice(0, hit.from))
  const after = Array.from(hit.snippet.slice(hit.to))
  const left = Math.max(22, 56 - after.length)
  const right = Math.max(34, 56 - before.length)
  return (
    <code>
      {before.length > left && '…'}
      {before.slice(-left).join('')}
      <mark>{hit.snippet.slice(hit.from, hit.to)}</mark>
      {after.slice(0, right).join('')}
      {after.length > right && '…'}
    </code>
  )
}

export default function RepositorySearch({ act, worker, field, selected, choose }: Props) {
  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Results>()
  const [error, setError] = useState('')
  const version = useRef(0)
  const list = useRef<HTMLDivElement>(null)

  function reset() {
    version.current++
    setResult(undefined)
    setError('')
  }
  function edit(value: string) {
    reset()
    setQuery(value)
  }
  // Only submit explicitly. While a checkout scan is in progress, edits
  // invalidate its result without starting more simultaneous disk reads.
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !query.trim()) return
    reset()
    const request = version.current
    setBusy(true)
    try {
      const data = await act('searchFiles', { worker, query, caseSensitive })
      if (request === version.current) setResult(data)
    } catch (err) {
      if (request === version.current)
        setError(err instanceof Error ? err.message : 'Could not search this checkout.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="files-repo-search" aria-label="Repository search">
      <form onSubmit={submit} autoComplete="off">
        <div className="files-search">
          <input
            type="text"
            aria-label="Search file contents"
            placeholder="Search file contents…"
            ref={field}
            spellCheck={false}
            autoCapitalize="off"
            maxLength={128}
            value={query}
            onChange={(e) => edit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.preventDefault()
                edit('')
              } else if (e.key === 'ArrowDown' && result?.matches.length) {
                e.preventDefault()
                list.current?.querySelector('button')?.focus()
              }
            }}
          />
          {query && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Clear search"
              onClick={() => {
                edit('')
                field.current?.focus()
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>
        <button
          className="icon-btn"
          type="button"
          title="Match case"
          aria-label="Match case"
          aria-pressed={caseSensitive}
          onClick={() => {
            reset()
            setCaseSensitive(!caseSensitive)
            field.current?.focus()
          }}
        >
          <CaseSensitive size={18} />
        </button>
        <button
          type="submit"
          className="btn primary"
          title="Search repository"
          aria-label="Search repository"
          disabled={busy || !query.trim()}
        >
          {busy ? <LoaderCircle className="files-busy" size={15} /> : <Search size={15} />}
        </button>
      </form>
      <div className="files-list" ref={list} aria-busy={busy}>
        {!result ? (
          <div role="status" className="files-hint">
            {busy
              ? 'Searching this checkout…'
              : error || 'Type text and press Enter to search this checkout.'}
          </div>
        ) : (
          <>
            <div className="files-search-summary" role="status">
              {result.matches.length
                ? result.matches.length + (result.matches.length === 1 ? ' matching line' : ' matching lines')
                : 'No matches in searched files'}
              {result.partial && (
                <div className="files-partial">
                  <span>
                    <TriangleAlert size={13} />
                    Partial search
                  </span>
                  {result.reasons.join(' ')}
                </div>
              )}
            </div>
            {result.matches.map((item, index) => (
              <button
                className="files-match"
                key={item.path + ':' + item.line}
                aria-label={item.path + ', line ' + item.line}
                aria-description={item.snippet}
                title={item.path + ':' + item.line + '\n' + item.snippet}
                aria-current={selected === item ? 'true' : undefined}
                onClick={() => choose(item)}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                  e.preventDefault()
                  const next = index + (e.key === 'ArrowUp' ? -1 : 1)
                  if (next < 0) field.current?.focus()
                  else list.current?.querySelectorAll('button')[next]?.focus()
                }}
              >
                <span>
                  <strong>
                    <bdi>{item.path}</bdi>
                  </strong>
                  <small>Line {item.line}</small>
                </span>
                <Snippet hit={item} />
              </button>
            ))}
          </>
        )}
      </div>
      <div className="files-count">
        {result && (
          <span>
            {result.scanned.toLocaleString()} {result.scanned === 1 ? 'file' : 'files'} searched
          </span>
        )}
        <span>{result?.skipped ? result.skipped.toLocaleString() + ' skipped' : 'Read-only'}</span>
      </div>
    </section>
  )
}
