import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  Copy,
  FolderOpen,
  GitBranch,
  LoaderCircle,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import type { Action, DetailProps } from '../types'
import { checkoutChanged, validCheckoutId } from '../../server/files/scope.mjs'
import Navigator, { type FileEntry } from './Navigator'
import RepositorySearch, { type SearchHit, type SearchOptions } from './RepositorySearch'
import Source from './Source'
import { ExcerptBar, ExcerptReview } from './ExcerptReview'
import { checkedRead, combine, unchanged, type Preview, type Selection } from './excerpts'
import { captureRange, type CapturedExcerpt, type FileEvidence } from './provenance'
import './files.css'

type Listing = { files: FileEntry[]; total: number; truncated: boolean; branch: string; checkoutId: string }
type Result<T> = { key: string; value?: T; error?: string }

// Project events recreate act even when the checkout hasn't changed. Only an explicit
// refresh, path or query change should read again. The parent keys each checkout.
function useRead<T>(
  act: Action,
  type: 'listFiles' | 'readFile',
  worker: string,
  revision: number,
  input?: string,
  delay = 0,
) {
  const current = useRef(act)
  current.current = act
  const [result, setResult] = useState<Result<T>>()
  const key = JSON.stringify([type, worker, revision, input])
  useEffect(() => {
    setResult(undefined)
    if (input === undefined) return
    let active = true
    const timer = window.setTimeout(() => {
      const field = type === 'listFiles' ? 'query' : 'path'
      current.current(type, { worker, [field]: input }).then(
        (value) => {
          if (active) setResult({ key, value })
        },
        (error) => {
          if (active) setResult({ key, error: error.message || 'Cannot access this checkout.' })
        },
      )
    }, delay)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [key, input, revision, type, worker, delay])
  return result?.key === key ? result : undefined
}

function Notice({
  message,
  retry,
  busy,
  retryLabel = 'Try again',
}: {
  message: string
  retry?: () => void
  busy?: boolean
  retryLabel?: string
}) {
  return (
    <div className="files-notice" role="status">
      {busy && <LoaderCircle className="files-busy" size={18} />}
      <p>{message}</p>
      {retry && (
        <button className="btn" onClick={retry}>
          {retryLabel}
        </button>
      )}
    </div>
  )
}

function CopyPath({ path }: { path: string }) {
  const [status, setStatus] = useState('')
  useEffect(() => {
    if (!status) return
    const timer = window.setTimeout(() => setStatus(''), 1800)
    return () => window.clearTimeout(timer)
  }, [status])
  async function copy() {
    try {
      await navigator.clipboard.writeText(path)
      setStatus('Path copied')
    } catch {
      setStatus('Copy failed')
    }
  }
  return (
    <button className="icon-btn files-copy" aria-label="Copy path" title="Copy path" onClick={copy}>
      {status === 'Path copied' ? <Check size={14} /> : <Copy size={14} />}
      {status && <span role="status">{status}</span>}
    </button>
  )
}

export default function Files(props: DetailProps) {
  const { p, panel } = props
  return <ProjectFiles key={JSON.stringify([p.id, panel.worker, panel.file])} {...props} />
}

function ProjectFiles(props: DetailProps) {
  const { p, panel } = props
  const [worker, setWorker] = useState(() => {
    const initial = p.workers.find((w) => w.id === panel.worker)
    return initial && !initial.cwd ? '' : panel.worker || ''
  })
  const cwd = p.workers.find((w) => w.id === worker)?.cwd
  return (
    <Checkout
      {...props}
      key={JSON.stringify([worker, cwd, p.cwd, p.demo])}
      worker={worker}
      choose={setWorker}
    />
  )
}

function Checkout({
  p,
  panel,
  open,
  close,
  act,
  worker,
  choose,
}: DetailProps & {
  worker: string
  choose: (id: string) => void
}) {
  const [revision, setRevision] = useState(0)
  const [filter, setFilter] = useState('')
  const [selection, setSelection] = useState(panel.file)
  const [searching, setSearching] = useState(false)
  const [search, setSearch] = useState<SearchOptions>({ query: '', scope: '', caseSensitive: false })
  const [hit, setHit] = useState<SearchHit>()
  const [readVersion, setReadVersion] = useState(0)
  const [pending, setPending] = useState<Selection>()
  const [failed, setFailed] = useState<Selection>()
  const [excerpts, setExcerpts] = useState<CapturedExcerpt[]>([])
  const [reviewing, setReviewing] = useState(false)
  const view = useRef<HTMLElement>(null)
  const searchField = useRef<HTMLInputElement>(null)
  const [showFile, setShowFile] = useState(!!panel.file)
  const selected = p.workers.find((w) => w.id === worker)
  const agents = p.workers.filter((w) => !w.archived && (w.cwd || p.cwd) === (selected?.cwd || p.cwd))
  // For a shared checkout without an explicit owner, the task form chooses a
  // shared agent. Keep the draft key stable when it creates the first one.
  const assignee = agents.find((w) => w.id === (worker || panel.worker)) || (worker ? agents[0] : undefined)
  const archived = !!worker && (!selected || !assignee)
  function refresh() {
    setReviewing(false)
    setPending(undefined)
    setHit(undefined)
    setRevision((n) => n + 1)
  }
  const result = useRead<Listing>(act, 'listFiles', worker, revision, '')
  // A late failure from an earlier request cannot expire a refreshed list.
  const [expired, setExpired] = useState(-1)
  const stale = expired === revision || (!!result?.value && !validCheckoutId(result.value.checkoutId))
  const list = stale ? undefined : result?.value
  const readHere = checkedRead(act, list?.checkoutId, () => setExpired((n) => Math.max(n, revision)))
  const previousCheckout = useRef<string>(undefined)
  useLayoutEffect(() => {
    if (!list) return
    // A refresh can discover a different checkout at the identical path.
    if (previousCheckout.current && previousCheckout.current !== list.checkoutId) setExcerpts([])
    previousCheckout.current = list.checkoutId
  }, [list])
  const query = filter.trim()
  const remote = !searching && list?.truncated && query ? query : undefined
  const matches = useRead<Listing>(readHere, 'listFiles', worker, revision, remote, 160)
  const branch = list?.branch

  const path =
    list && (selection || list.files.find((f) => /^readme\.md$/i.test(f.path))?.path || list.files[0]?.path)
  const read = useRead<Preview>(readHere, 'readFile', worker, revision + readVersion, path)
  const preview = read?.value
  function draft(items: CapturedExcerpt[]) {
    if (!list) return
    const { paths, context } = combine(items)
    const fileEvidence: FileEvidence = {
      project: p.id,
      checkoutId: list.checkoutId,
      worker,
      cwd: p.demo ? '' : selected?.cwd || p.cwd || '',
      ranges: items.map(({ range }) => ({ ...range })),
    }
    open({
      kind: 'task',
      worker: assignee?.id,
      file: paths.join(', '),
      evidenceKind: 'files',
      contextDraft: context,
      fileEvidence,
    })
  }
  // A preview can stay open while another worker edits or removes the file.
  // Validate again at handoff, without replacing a user's selection silently.
  const checkedPath = pending?.excerpt.source.path
  const changed = pending && failed === pending
  const checking = !!pending && !changed
  const capture = useEffectEvent(async ({ excerpt }: Selection, active: () => boolean) => {
    // Leave the checked read until last, even if computing the digest stalls.
    const range = await captureRange(excerpt)
    if (!active()) return
    const current = await readHere('readFile', { worker, path: excerpt.source.path })
    if (unchanged(excerpt.source, current)) return { ...excerpt, range }
  })
  const accept = useEffectEvent((choice: Selection, item?: CapturedExcerpt) => {
    if (!list || pending !== choice) return
    if (!item) return setFailed(choice)
    setPending(undefined)
    if (archived) return
    if (choice.add) setExcerpts((items) => [...items, item])
    else draft([item])
  })
  useEffect(() => {
    setFailed(undefined)
    if (!pending) return
    let active = true
    capture(pending, () => active)
      .catch(() => undefined)
      .then((item) => {
        if (active) accept(pending, item)
      })
    return () => {
      active = false
    }
  }, [pending])
  const busy = !stale && (!result || (!!path && !read) || checking)
  const split = path ? path.lastIndexOf('/') + 1 : 0
  const filtered = remote ? matches?.value : list
  function leaveFile() {
    // Let Add finish against the original file while the user browses onward.
    // A direct task draft, however, should never open after leaving its file.
    if (!pending?.add || !checking) setPending(undefined)
  }
  function select(path: string, match?: SearchHit) {
    leaveFile()
    // Recheck permissions and line contents even for a match in the open file.
    setReadVersion((n) => n + 1)
    setHit(match)
    setSelection(path)
    setShowFile(true)
  }
  function openSearch() {
    setPending((choice) => (choice?.add ? choice : undefined))
    setReviewing(false)
    setSearching(true)
    setShowFile(false)
    requestAnimationFrame(() => searchField.current?.select())
  }

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.key.toLowerCase() !== 'f') return
      if (event.altKey || event.defaultPrevented || !view.current?.getClientRects().length) return
      event.preventDefault()
      openSearch()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  return (
    <section className="files-view" ref={view}>
      <div className="files-head">
        <span className="files-icon">
          <FolderOpen size={19} />
        </span>
        <div className="files-heading">
          <h2>Project files</h2>
          <div title={selected?.cwd || p.cwd}>
            {p.demo && <strong>Demo</strong>}
            <span>{p.name}</span>
            {branch && (
              <>
                <GitBranch size={12} />
                <span title={branch}>{branch}</span>
              </>
            )}
          </div>
        </div>
        <select
          aria-label="Checkout"
          title={selected?.cwd || p.cwd}
          value={worker}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">{p.demo ? 'Example checkout' : 'Shared checkout'}</option>
          {worker && !selected && <option value={worker}>Unavailable checkout</option>}
          {p.workers
            .filter((w) => w.cwd)
            .map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
                {w.archived ? ' (archived)' : ''}
              </option>
            ))}
        </select>
        <button
          className="icon-btn"
          title="Refresh files"
          aria-label="Refresh files"
          onClick={refresh}
          disabled={busy}
        >
          <RefreshCw size={16} className={busy ? 'files-busy' : ''} />
        </button>
        <button className="icon-btn" title="Close" aria-label="Close project files" onClick={close}>
          <X size={18} />
        </button>
      </div>
      {list && changed && checkedPath !== path && !reviewing && (
        <div className="files-warning" role="status">
          <span>Could not add {pending.excerpt.citation}. The file changed or is unavailable.</span>
          <button className="icon-btn" aria-label="Dismiss warning" onClick={() => setPending(undefined)}>
            <X size={14} />
          </button>
        </div>
      )}
      {list && excerpts.length > 0 && (
        <ExcerptBar
          excerpts={excerpts}
          reviewing={reviewing}
          canSwitch={p.workers.some((w) => w.cwd)}
          busy={checking}
          toggle={() => setReviewing(!reviewing)}
        />
      )}
      {list && reviewing && (
        <ExcerptReview
          act={readHere}
          worker={worker}
          excerpts={excerpts}
          archived={archived}
          remove={(item) => {
            setExcerpts(excerpts.filter((x) => x !== item))
            if (excerpts.length === 1) setReviewing(false)
          }}
          invalidate={(items) => {
            if (path && items.some((item) => item.source.path === path)) select(path)
          }}
          draft={() => draft(excerpts)}
        />
      )}
      {stale ? (
        <Notice message={checkoutChanged} retry={refresh} retryLabel="Refresh file list" />
      ) : !list || (!list.files.length && !path) ? (
        !reviewing && (
          <Notice
            message={list ? 'No files available in this checkout.' : result?.error || 'Reading files…'}
            retry={result?.error ? refresh : undefined}
            busy={!result}
          />
        )
      ) : (
        <div className="files-body" data-preview={showFile} hidden={reviewing}>
          <div className="files-rail" data-search={searching}>
            <div className="files-switch" role="group" aria-label="Project navigation">
              <button aria-pressed={!searching} onClick={() => setSearching(false)}>
                <FolderOpen size={14} /> Files
              </button>
              <button
                aria-pressed={searching}
                title="Search file contents (Ctrl or ⌘ + Shift + F)"
                onClick={openSearch}
              >
                <Search size={14} /> Search
              </button>
            </div>
            <Navigator
              files={filtered?.files}
              total={filtered?.total}
              truncated={filtered?.truncated}
              error={matches?.error}
              filter={filter}
              setFilter={setFilter}
              path={path}
              select={select}
              searchHere={(folder) => {
                setSearch({ ...search, scope: folder + '/' })
                openSearch()
              }}
            />
            <RepositorySearch
              key={JSON.stringify([branch, selected?.branch, p.branch])}
              active={searching && !reviewing}
              options={search}
              change={setSearch}
              act={readHere}
              worker={worker}
              field={searchField}
              selected={hit}
              choose={(item) => select(item.path, item)}
            />
          </div>
          {path && (
            <section className="files-preview" key={path} aria-label="File preview">
              <div className="files-path">
                <button
                  className="icon-btn files-back"
                  aria-label="Back to files"
                  onClick={() => {
                    leaveFile()
                    setShowFile(false)
                  }}
                >
                  <ArrowLeft size={16} />
                </button>
                <div className="files-name" title={path}>
                  <span>{path.slice(0, split)}</span>
                  <strong>{path.slice(split)}</strong>
                </div>
                <CopyPath path={path} />
                {preview && (
                  <small>
                    {preview.size < 1024 ? preview.size + ' B' : (preview.size / 1024).toFixed(1) + ' KiB'}
                  </small>
                )}
              </div>
              {!preview ? (
                <Notice
                  message={read?.error || 'Reading file…'}
                  retry={read?.error ? refresh : undefined}
                  busy={!read}
                />
              ) : changed && checkedPath === path ? (
                <Notice
                  message="This file changed or is unavailable. Refresh and select the lines again."
                  retry={refresh}
                />
              ) : preview.binary ? (
                <Notice message="Binary file. Only UTF-8 text can be previewed." />
              ) : !preview.text ? (
                <Notice message="This file is empty." />
              ) : (
                <Source
                  source={preview}
                  excerpts={excerpts}
                  hit={hit}
                  archived={archived}
                  checking={checking}
                  draft={setPending}
                />
              )}
            </section>
          )}
        </div>
      )}
    </section>
  )
}
