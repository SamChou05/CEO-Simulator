import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, Copy, FolderOpen, GitBranch, LoaderCircle, RefreshCw, X } from 'lucide-react'
import type { Action, DetailProps } from '../types'
import Navigator, { type FileEntry } from './Navigator'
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
  const [worker, setWorker] = useState(() => p.workers.find((w) => w.id === panel.worker && w.cwd)?.id || '')
  return <Checkout {...props} key={JSON.stringify([p.id, worker])} worker={worker} choose={setWorker} />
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
  const [showFile, setShowFile] = useState(!!panel.file)
  const selected = p.workers.find((w) => w.id === worker)
  const agents = p.workers.filter((w) => !w.archived && (w.cwd || p.cwd) === (selected?.cwd || p.cwd))
  const assignee = agents.find((w) => w.id === (worker || panel.worker)) || agents[0]
  const refresh = () => setRevision((n) => n + 1)
  const result = useRead<Listing>(act, 'listFiles', worker, revision, '')
  const list = result?.value
  const query = filter.trim()
  const remote = list?.truncated && query ? query : undefined
  const matches = useRead<Listing>(act, 'listFiles', worker, revision, remote, 160)
  const branch = list?.branch || selected?.branch || p.branch

  const path =
    list && (selection || list.files.find((f) => /^readme\.md$/i.test(f.path))?.path || list.files[0]?.path)
  const read = useRead<Preview>(act, 'readFile', worker, revision, path)
  const preview = read?.value
  const busy = !result || (!!path && !read)
  const split = path ? path.lastIndexOf('/') + 1 : 0
  const filtered = remote ? matches?.value : list
  function select(path: string) {
    setSelection(path)
    setShowFile(true)
  }

  return (
    <section className="files-view">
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
          {path && (
            <section className="files-preview" key={path} aria-label="File preview">
              <div className="files-path">
                <button
                  className="icon-btn files-back"
                  aria-label="Back to files"
                  onClick={() => setShowFile(false)}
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
              ) : preview.binary ? (
                <Notice message="Binary file. Only UTF-8 text can be previewed." />
              ) : !preview.text ? (
                <Notice message="This file is empty." />
              ) : (
                <Source
                  path={path}
                  text={preview.text}
                  truncated={preview.truncated}
                  archived={!!worker && !assignee}
                  draft={(contextDraft) => open({ kind: 'task', worker: assignee?.id, contextDraft })}
                />
              )}
            </section>
          )}
        </div>
      )}
    </section>
  )
}
