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
import { FileIntroduction, PinFile, QuickFiles } from './QuickFiles'
import { relativeFile, useFileShortcuts } from './shortcuts'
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
  // A direct file request belongs only to the initially requested checkout.
  const [initial, setInitial] = useState(panel.file)
  useEffect(() => setInitial(undefined), [])
  return <ProjectFiles key={JSON.stringify([p.id, panel.worker, panel.file])} {...props} initial={initial} />
}

function ProjectFiles(props: DetailProps & { initial?: string }) {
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
  initial,
  foreground,
  worker,
  choose,
}: DetailProps & {
  initial?: string
  worker: string
  choose: (id: string) => void
}) {
  const [revision, setRevision] = useState(0)
  const [filter, setFilter] = useState('')
  const request = useRef(initial)
  const [selection, setSelection] = useState<{ path: string; checkoutId: string; revision: number }>()
  const [searching, setSearching] = useState(false)
  const [search, setSearch] = useState<SearchOptions>({ query: '', scope: '', caseSensitive: false })
  const [hit, setHit] = useState<SearchHit>()
  const [readVersion, setReadVersion] = useState(0)
  const [discovered, setDiscovered] = useState<string[]>([])
  const [pending, setPending] = useState<Selection>()
  const [failed, setFailed] = useState<Selection>()
  const [excerpts, setExcerpts] = useState<CapturedExcerpt[]>([])
  const [reviewing, setReviewing] = useState(false)
  const view = useRef<HTMLElement>(null)
  const searchField = useRef<HTMLInputElement>(null)
  const [showFile, setShowFile] = useState(false)
  const selected = p.workers.find((w) => w.id === worker)
  const agents = p.workers.filter((w) => !w.archived && (w.cwd || p.cwd) === (selected?.cwd || p.cwd))
  // For a shared checkout without an explicit owner, the task form chooses a
  // shared agent. Keep the draft key stable when it creates the first one.
  const assignee = agents.find((w) => w.id === (worker || panel.worker)) || (worker ? agents[0] : undefined)
  const archived = !!worker && (!selected || !assignee)
  function clearPreview() {
    setSelection(undefined)
    setHit(undefined)
    setShowFile(false)
  }
  function refresh() {
    setDiscovered([])
    if (!showFile && window.matchMedia('(max-width: 740px)').matches) clearPreview()
    setReviewing(false)
    setPending(undefined)
    setHit(undefined)
    setRevision((n) => n + 1)
  }
  const unavailable = !!worker && !selected?.cwd
  const result = useRead<Listing>(act, 'listFiles', worker, revision, unavailable ? undefined : '')
  // A late failure from an earlier request cannot expire a refreshed list.
  const [expired, setExpired] = useState(-1)
  const stale = expired === revision || (!!result?.value && !validCheckoutId(result.value.checkoutId))
  const list = stale ? undefined : result?.value
  const readHere = checkedRead(act, list?.checkoutId, () => setExpired((n) => Math.max(n, revision)))
  const previousCheckout = useRef<string>(undefined)
  useLayoutEffect(() => {
    if (!list) return
    // A refresh can discover a different checkout at the identical path.
    if (previousCheckout.current && previousCheckout.current !== list.checkoutId) {
      clearPreview()
      setExcerpts([])
    }
    previousCheckout.current = list.checkoutId
    if (relativeFile(request.current)) {
      setSelection({ path: request.current, checkoutId: list.checkoutId, revision })
      request.current = undefined
      setShowFile(true)
    }
  }, [list, revision])
  const query = filter.trim()
  const remote = !searching && !reviewing && list?.truncated && query ? query : undefined
  const matches = useRead<Listing>(readHere, 'listFiles', worker, revision, remote, 160)
  const branch = list?.branch

  const shortcuts = useFileShortcuts(p, worker, list)
  // Never read a default or remembered file. Even Refresh cannot transfer
  // the selected path to a replacement checkout with the same location.
  const path = list && selection?.checkoutId === list.checkoutId ? selection.path : undefined
  const listed = (value: string) =>
    !!list && (list.truncated || list.files.some((file) => file.path === value))
  // An explicit search can find new files created since the directory listing.
  const missing = !!path && selection?.revision !== revision && !listed(path)
  const read = useRead<Preview>(
    readHere,
    'readFile',
    worker,
    revision + readVersion,
    missing ? undefined : path,
  )
  const preview = read?.value?.path === path ? read?.value : undefined
  const available = (item: string) => listed(item) || discovered.includes(item)
  const remembered = useRef<typeof selection>(undefined)
  useEffect(() => {
    if (
      !shortcuts.ready ||
      !preview ||
      !selection ||
      remembered.current === selection ||
      foreground === false ||
      !showFile ||
      reviewing
    )
      return
    remembered.current = selection
    // Preserve fresh search discoveries until the next explicit listing.
    if (!listed(preview.path)) {
      const kept = new Set([...shortcuts.pins.paths, ...shortcuts.recent.paths])
      setDiscovered((paths) => [
        preview.path,
        ...paths.filter((item) => item !== preview.path && kept.has(item)),
      ])
    }
    shortcuts.recent.change(preview.path, true)
  }, [shortcuts, selection, preview, foreground, showFile, reviewing])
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
  const busy = !unavailable && !stale && (!result || (!!path && !missing && !read) || checking)
  const split = path ? path.lastIndexOf('/') + 1 : 0
  const filtered = remote ? matches?.value : list
  function leaveFile() {
    // Let Add finish against the original file while the user browses onward.
    // A direct task draft, however, should never open after leaving its file.
    if (!pending?.add || !checking) setPending(undefined)
  }
  function select(path: string, match?: SearchHit) {
    if (!list) return
    leaveFile()
    // Recheck permissions and line contents even for a match in the open file.
    setReadVersion((n) => n + 1)
    setHit(match)
    setSelection({ path, checkoutId: list.checkoutId, revision })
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
    if (foreground === false) return
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [foreground])

  return (
    <section className="files-view" ref={view}>
      <div className="files-head">
        <span className="files-icon">
          <FolderOpen size={19} />
        </span>
        <div className="files-heading">
          <h2>Project files</h2>
          <div title={unavailable ? undefined : selected?.cwd || p.cwd}>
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
          title={unavailable ? undefined : selected?.cwd || p.cwd}
          value={worker}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">{p.demo ? 'Example checkout' : 'Shared checkout'}</option>
          {unavailable && <option value={worker}>Unavailable checkout</option>}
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
          disabled={busy || unavailable}
        >
          <RefreshCw size={16} className={busy ? 'files-busy' : ''} />
        </button>
        <button className="icon-btn" title="Close" aria-label="Close project files" onClick={close}>
          <X size={18} />
        </button>
      </div>
      {list && (shortcuts.pins.temporary || shortcuts.recent.temporary) && (
        <div className="files-warning" role="status">
          Browser storage unavailable. File shortcuts may be lost on reload.
        </div>
      )}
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
            if (path && items.some((item) => item.source.path === path)) clearPreview()
          }}
          draft={() => draft(excerpts)}
        />
      )}
      {unavailable ? (
        <Notice message="This checkout is unavailable. Choose an agent in this project or select the shared checkout." />
      ) : stale ? (
        <Notice message={checkoutChanged} retry={refresh} retryLabel="Refresh file list" />
      ) : !list ? (
        !reviewing && (
          <Notice
            message={result?.error || 'Reading files…'}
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
              shortcuts={
                <QuickFiles shortcuts={shortcuts} available={available} select={select} path={path} />
              }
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
          {!path && <FileIntroduction />}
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
                {preview && !(changed && checkedPath === path) && (
                  <PinFile path={path} shortcuts={shortcuts} />
                )}
                <CopyPath path={path} />
                {preview && (
                  <small>
                    {preview.size < 1024 ? preview.size + ' B' : (preview.size / 1024).toFixed(1) + ' KiB'}
                  </small>
                )}
              </div>
              {!preview ? (
                <Notice
                  message={
                    read?.error ||
                    (missing || read ? 'This file is unavailable in this checkout.' : 'Reading file…')
                  }
                  retry={missing || read ? refresh : undefined}
                  busy={!missing && !read}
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
                  foreground={foreground !== false && !reviewing}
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
