import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import {
  CaseSensitive,
  ChevronLeft,
  ChevronRight,
  FolderSearch,
  LoaderCircle,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react'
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
  firstCursor?: string
  nextCursor?: string
}
export type SearchOptions = { query: string; caseSensitive: boolean; scope: string }
type Page = { options: SearchOptions; cursors: string[]; result?: Results; error?: string }
type Props = {
  options: SearchOptions
  change: (options: SearchOptions) => void
  active: boolean
  act: Action
  worker: string
  field: RefObject<HTMLInputElement | null>
  selected?: SearchHit
  choose: (item: SearchHit) => void
}

function summary(result: Results, previous: boolean, scope: string) {
  const count = result.matches.length
  if (count) return count + (count === 1 ? ' matching line' : ' matching lines')
  if (result.nextCursor || previous) return 'No matches on this page'
  if (!result.scanned && scope) return 'No searchable files at this path. Check the spelling and case.'
  return 'No matches in searched files'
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

export default function RepositorySearch({
  act,
  worker,
  field,
  selected,
  choose,
  active,
  options,
  change,
}: Props) {
  const { query, scope, caseSensitive } = options
  const [pending, setPending] = useState<SearchOptions>()
  const busy = !!pending
  const [page, setPage] = useState<Page>()
  const version = useRef(0)
  const list = useRef<HTMLDivElement>(null)
  const current = page?.options === options ? page : undefined
  const { result, error, cursors = [] } = current ?? {}
  const next = result?.nextCursor
  const previous = cursors.length > 1

  // The Files tab stays mounted. Keep finished pages, but never accept a late
  // response after leaving Search, editing the request or changing checkout.
  useLayoutEffect(
    () => () => {
      version.current++
    },
    [options, active],
  )

  async function search(history: string[]) {
    if (busy || !active || !query.trim()) return
    const request = ++version.current
    setPage(undefined)
    setPending(options)
    list.current?.scrollTo(0, 0)
    try {
      const data: Results = await act('searchFiles', {
        worker,
        query,
        caseSensitive,
        scope: scope || undefined,
        cursor: history.at(-1),
      })
      if (request === version.current) {
        const cursors = data.firstCursor ? [data.firstCursor] : history
        setPage({ options, cursors, result: data })
      }
    } catch (err) {
      if (request === version.current)
        setPage({
          options,
          cursors: [],
          error: err instanceof Error ? err.message : 'Could not search this checkout.',
        })
    } finally {
      setPending(undefined)
    }
  }

  return (
    <section className="files-repo-search" aria-label="Repository search">
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void search([])
        }}
        autoComplete="off"
      >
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
            onChange={(e) => change({ ...options, query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.preventDefault()
                change({ ...options, query: '' })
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
                change({ ...options, query: '' })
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
            change({ ...options, caseSensitive: !caseSensitive })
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
        <div className="files-search files-search-path">
          <FolderSearch size={14} />
          <input
            aria-label="Search path"
            placeholder="Entire checkout"
            title={scope || 'Exact folder or file path'}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            value={scope}
            onChange={(e) => change({ ...options, scope: e.target.value })}
            onPaste={(event) => {
              if (/[\r\n]/.test(event.clipboardData.getData('text/plain'))) {
                event.preventDefault()
                version.current++
                setPage({ options, cursors: [], error: 'Paste one folder or file path on a single line.' })
              }
            }}
          />
          {scope && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Clear search path"
              title="Clear path and search the entire checkout next time"
              onClick={() => {
                change({ ...options, scope: '' })
                field.current?.focus()
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>
      </form>
      <div className="files-list" ref={list} aria-busy={busy}>
        {!result ? (
          <div role="status" className="files-hint">
            {busy
              ? pending === options
                ? 'Searching…'
                : 'Waiting for the previous search to finish…'
              : error ||
                'Press Enter to search. Use an exact folder or file path such as src/ or README.md. Paths are case-sensitive.'}
          </div>
        ) : (
          <>
            <div className="files-search-summary" role="status">
              {summary(result, previous, scope)}
              {scope && (
                <div className="files-scope-summary">
                  In <bdi>{scope}</bdi>
                </div>
              )}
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
      {(next || previous) && (
        <nav className="files-pager" aria-label="Search pages">
          <button
            className="icon-btn"
            aria-label="Previous page"
            title="Previous page"
            disabled={!previous}
            onClick={() => search(cursors.slice(0, -1))}
          >
            <ChevronLeft size={16} />
          </button>
          <span>Page {cursors.length}</span>
          <button
            className="icon-btn"
            aria-label="Next page"
            title="Next page"
            disabled={!next}
            onClick={() => next && search([...cursors, next])}
          >
            <ChevronRight size={16} />
          </button>
        </nav>
      )}
      <div className="files-count">
        {result && (
          <span>
            {result.scanned.toLocaleString()} {result.scanned === 1 ? 'file' : 'files'} searched
          </span>
        )}
        <span>{result?.skipped ? result.skipped.toLocaleString() + ' not searched' : 'Read-only'}</span>
      </div>
    </section>
  )
}
