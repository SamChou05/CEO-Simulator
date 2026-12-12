import { useEffect, useRef, useState } from 'react'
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
import Navigator, { type FileEntry } from './Navigator'
import RepositorySearch, { type SearchHit } from './RepositorySearch'
import Source from './Source'
import './files.css'

type Listing = { files: FileEntry[]; total: number; truncated: boolean; branch: string }
type Preview = { path: string; text: string; binary: boolean; size: number; truncated: boolean }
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

function Notice({ message, retry, busy }: { message: string; retry?: () => void; busy?: boolean }) {
  return (
    <div className="files-notice" role="status">
      {busy && <LoaderCircle className="files-busy" size={18} />}
      <p>{message}</p>
      {retry && (
        <button className="btn" onClick={retry}>
          Try again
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
  return <Checkout {...props} key={worker} worker={worker} choose={setWorker} />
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
  const [hit, setHit] = useState<SearchHit>()
  const [readVersion, setReadVersion] = useState(0)
  const [pending, setPending] = useState<string>()
  const view = useRef<HTMLElement>(null)
  const searchField = useRef<HTMLInputElement>(null)
  const [showFile, setShowFile] = useState(!!panel.file)
  const selected = p.workers.find((w) => w.id === worker)
  const agents = p.workers.filter((w) => !w.archived && (w.cwd || p.cwd) === (selected?.cwd || p.cwd))
  // For a shared checkout without an explicit owner, the task form chooses a
  // shared agent. Keep the draft key stable when it creates the first one.
  const assignee = agents.find((w) => w.id === (worker || panel.worker)) || (worker ? agents[0] : undefined)
  function refresh() {
    setPending(undefined)
    setHit(undefined)
    setRevision((n) => n + 1)
  }
  const result = useRead<Listing>(act, 'listFiles', worker, revision, '')
  const list = result?.value
  const query = filter.trim()
  const remote = !searching && list?.truncated && query ? query : undefined
  const matches = useRead<Listing>(act, 'listFiles', worker, revision, remote, 160)
  const branch = list?.branch || selected?.branch || p.branch

  const path =
    list && (selection || list.files.find((f) => /^readme\.md$/i.test(f.path))?.path || list.files[0]?.path)
  const read = useRead<Preview>(act, 'readFile', worker, revision + readVersion, path)
  const preview = read?.value
  // A preview can stay open while another worker edits or removes the file.
  // Validate again at handoff, without replacing a user's selection silently.
  const check = useRead<Preview>(act, 'readFile', worker, revision + readVersion, pending ? path : undefined)
  const current = check?.value
  const changed =
    pending &&
    check &&
    (!current ||
      current.binary ||
      current.path !== path ||
      current.text !== preview?.text ||
      current.size !== preview.size ||
      current.truncated !== preview.truncated)
  useEffect(() => {
    if (!pending || !check || changed || !path) return
    setPending(undefined)
    if (worker && !assignee) return
    open({ kind: 'task', worker: assignee?.id, file: path, contextDraft: pending })
  }, [pending, check, changed, path, worker, assignee, open])
  const busy = !result || (!!path && !read)
  const split = path ? path.lastIndexOf('/') + 1 : 0
  const filtered = remote ? matches?.value : list
  function select(path: string, match?: SearchHit) {
    setPending(undefined)
    // Recheck permissions and line contents even for a match in the open file.
    setReadVersion((n) => n + 1)
    setHit(match)
    setSelection(path)
    setShowFile(true)
  }
  function openSearch() {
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
      {!list ? (
        <Notice
          message={result?.error || 'Reading files…'}
          retry={result?.error ? refresh : undefined}
          busy={!result}
        />
      ) : !list.files.length && !path ? (
        <Notice message="No files available in this checkout." />
      ) : (
        <div className="files-body" data-preview={showFile}>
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
            />
            <RepositorySearch
              act={act}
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
                    setPending(undefined)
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
              ) : changed ? (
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
                  path={path}
                  text={preview.text}
                  hit={hit}
                  truncated={preview.truncated}
                  archived={!!worker && !assignee}
                  checking={!!pending}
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
