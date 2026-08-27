import { useMemo, useRef, useState, type ReactNode } from 'react'
import LocationChoice, { type LocationAction } from './LocationChoice'
import { parseLocation, type FileLocation, type Lookup } from './location'
import { ChevronDown, ChevronRight, FileCode2, FileText, Folder, Search, X } from 'lucide-react'

export type FileEntry = { path: string; untracked: boolean }
type Row = { path: string; depth: number; folder?: boolean; untracked?: boolean }
type Props = {
  shortcuts?: ReactNode
  files?: FileEntry[]
  truncated?: boolean
  total?: number
  error?: string
  filter: string
  setFilter: (filter: string) => void
  path?: string
  select: (path: string, location?: FileLocation) => void
  lookup?: Lookup
  version: number
  searchHere: (folder: string) => void
}

function parents(path = '') {
  const dirs = new Set<string>()
  for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) dirs.add(path.slice(0, i))
  return dirs
}

// Build only the visible part of the tree. Search is always flat, including closed folders.
function rowsFor(files: FileEntry[], query: string, expanded: Set<string>): Row[] {
  if (query) return files.filter((f) => f.path.toLowerCase().includes(query)).map((f) => ({ ...f, depth: 0 }))
  const children = new Map<string, Row[]>()
  function add(parent: string, row: Row) {
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent)!.push(row)
  }
  const folders = new Set<string>()
  files.forEach((file) => {
    let parent = ''
    let depth = 0
    const path = file.path
    for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
      const dir = path.slice(0, i)
      if (!folders.has(dir)) {
        add(parent, { path: dir, depth, folder: true })
        folders.add(dir)
      }
      if (!expanded.has(dir)) return
      parent = dir
      depth++
    }
    add(parent, { ...file, depth })
  })
  const rows: Row[] = []
  function append(parent: string) {
    const group = children.get(parent) || []
    group.sort((a, b) => Number(!!b.folder) - Number(!!a.folder) || a.path.localeCompare(b.path))
    for (const row of group) {
      rows.push(row)
      if (row.folder && expanded.has(row.path)) append(row.path)
    }
  }
  append('')
  return rows
}

export default function Navigator({
  shortcuts,
  files,
  total,
  truncated,
  error,
  filter,
  setFilter,
  path,
  select,
  lookup,
  version,
  searchHere,
}: Props) {
  const [folder, setFolder] = useState('')
  const [expanded, setExpanded] = useState(() => parents(path))
  const [limit, setLimit] = useState(150)
  const buttons = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const action = useRef<LocationAction>(null)
  const [pasteError, setPasteError] = useState(false)
  const query = filter.trim().toLowerCase()
  const rows = useMemo(() => rowsFor(files || [], query, expanded), [files, query, expanded])
  const exact = query ? rows.find((row) => row.path === filter) : undefined
  const candidates = useMemo(() => parseLocation(filter), [filter])
  const location = !pasteError && !!lookup && candidates.length > 0
  const count = truncated ? total : query && files ? rows.length : files?.length
  const tabStop = Math.max(
    0,
    rows.slice(0, limit).findIndex((row) => row.path === path),
  )

  function change(value: string) {
    setPasteError(false)
    setFolder('')
    setFilter(value)
    setLimit(150)
    buttons.current?.scrollTo(0, 0)
  }
  function pick(row: Row, target?: FileLocation) {
    // The initial preview may already have opened this folder.
    setFolder(row.folder ? row.path : '')
    const next = new Set(expanded)
    if (row.folder) {
      if (next.has(row.path)) next.delete(row.path)
      else next.add(row.path)
    } else {
      for (const parent of parents(row.path)) next.add(parent)
      select(row.path, target)
    }
    setExpanded(next)
  }
  function focus(index: number) {
    if (index < 0) search.current?.focus()
    else buttons.current?.querySelectorAll('button')[index]?.focus()
  }
  return (
    <section className="files-nav" aria-label="Project file list">
      <div className="files-search">
        <Search size={14} />
        <input
          aria-label="Filter files"
          placeholder="Filter or paste path:line…"
          title="Filter files or open a location like src/app.ts:42:3 or src/app.ts#L42-L54"
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          value={filter}
          ref={search}
          maxLength={256}
          onPaste={(e) => {
            const field = e.currentTarget
            const pasted = e.clipboardData.getData('text/plain')
            const length = filter.length - (field.selectionEnd! - field.selectionStart!) + pasted.length
            // A text input silently strips newlines and clips long pastes.
            if (/[\r\n\0\u2028\u2029]/.test(pasted) || length > 256) {
              e.preventDefault()
              setPasteError(true)
            }
          }}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') {
              if (!e.repeat && !pasteError) {
                if (exact) pick(exact)
                else if (location) action.current?.activate()
                else if (rows.length) pick(rows[0])
              }
            } else if (e.key === 'ArrowDown') {
              if (rows.length) focus(0)
              else action.current?.focus()
            } else if (e.key === 'Escape' && (filter || pasteError)) change('')
            else return
            e.preventDefault()
          }}
        />
        {filter && (
          <button
            className="icon-btn"
            aria-label="Clear filter"
            onClick={() => {
              change('')
              search.current?.focus()
            }}
          >
            <X size={14} />
          </button>
        )}
      </div>
      {pasteError && (
        <div className="files-hint" role="alert">
          Paste one line of up to 256 characters.
        </div>
      )}
      {location && (
        <LocationChoice
          key={JSON.stringify([filter, version])}
          input={filter}
          candidates={candidates}
          action={action}
          lookup={lookup}
          exact={!!exact}
          open={(path, target) => pick({ path, depth: 0 }, target)}
        />
      )}
      {!query && shortcuts}
      {folder && (
        <button
          className="files-search-here"
          aria-label={'Search here in ' + folder}
          title={'Search here in ' + folder}
          onClick={() => searchHere(folder)}
        >
          <Search size={13} />
          Search here
          <span>
            <bdi>{folder}/</bdi>
          </span>
        </button>
      )}
      <div
        className="files-list"
        ref={buttons}
        onScroll={(e) => {
          const { scrollHeight, clientHeight, scrollTop } = e.currentTarget
          if (rows.length > limit && scrollHeight - clientHeight - scrollTop < 140) setLimit(limit + 150)
        }}
      >
        {!rows.length && !location && !pasteError && (
          <div className="files-hint" role="status">
            {error ||
              (!files
                ? 'Searching…'
                : !query
                  ? 'No files available in this checkout.'
                  : /(?::[+-]?\d|#L\d)/.test(filter)
                    ? 'No matching files. Try a relative path with a positive line, like src/app.ts:42 or src/app.ts#L42-L54.'
                    : 'No matching files')}
          </div>
        )}
        {rows.slice(0, limit).map((row, i) => {
          const slash = row.path.lastIndexOf('/') + 1
          const open = expanded.has(row.path)
          const Icon = row.folder ? Folder : /\.(md|mdx|markdown|txt)$/i.test(row.path) ? FileText : FileCode2
          return (
            <button
              key={row.path}
              className="files-item"
              aria-label={row.path}
              aria-expanded={row.folder ? open : undefined}
              aria-current={row.path === path ? 'true' : undefined}
              tabIndex={i === tabStop ? 0 : -1}
              title={row.path + (row.untracked ? ' · Untracked' : '')}
              style={{ paddingLeft: 8 + 14 * Math.min(row.depth, 6) }}
              onClick={() => pick(row)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') focus(i + 1)
                else if (e.key === 'ArrowUp') focus(i - 1)
                else if (row.folder && e.key === (open ? 'ArrowLeft' : 'ArrowRight')) pick(row)
                else return
                e.preventDefault()
              }}
            >
              {row.folder && (open ? <ChevronDown size={12} /> : <ChevronRight size={12} />)}
              <Icon size={15} />
              <span>
                <span>{row.path.slice(slash)}</span>
                {!!query && slash > 0 && <small>{row.path.slice(0, slash - 1)}</small>}
              </span>
              {row.untracked && <strong title="Untracked">U</strong>}
            </button>
          )
        })}
        {rows.length > limit && (
          <button className="files-more" onClick={() => setLimit(limit + 150)}>
            Show more
          </button>
        )}
      </div>
      <div className="files-count" role="status">
        {count !== undefined && (count > 0 || !location) && (
          <span>
            {truncated && files?.length + ' of '}
            {count.toLocaleString()} {count === 1 ? 'file' : 'files'}
          </span>
        )}
        <span>{truncated ? 'Filter to narrow' : 'Read-only'}</span>
      </div>
    </section>
  )
}
