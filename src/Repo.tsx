import { useEffect, useId, useRef, useState } from 'react'
import { ArrowUpRight, Folder, FolderOpen, History, X } from 'lucide-react'
import type { Action, Project } from './types'
import './repo.css'

type Props = {
  blank?: boolean
  close: () => void
  openProject: (id: string) => void
  act: Action
  projects: Project[]
}

const single = 'Enter one local folder path at a time.'
const local = 'Use a local folder path or a file:/// URL on this computer.'
const controls = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/

// Interpret only a single enclosing pair. No shell escaping, expansion or evaluation.
// The open action resolves ~, relative paths, symlinks and the actual Git root.
function repositoryPath(input: string): { path: string } | { error: string } {
  let path = input.trim()
  if (!path || controls.test(path)) return { error: single }
  const quote = path[0]
  if (quote === '"' || quote === "'") {
    if (path.length < 2 || path.indexOf(quote, 1) !== path.length - 1)
      return { error: 'Use one path with matching quotes.' }
    path = path.slice(1, -1)
  }
  if (/^file:/i.test(path)) {
    // Check the authority before decoding. URL constructors can silently
    // normalize extra slashes, backslashes and escaped dot segments.
    const match = /^file:(?:\/\/(?:localhost)?)?(\/(?!\/)[^?#\\]*)$/i.exec(path)
    if (!match || /%(?:2f|5c)/i.test(path)) return { error: local }
    try {
      path = decodeURIComponent(match[1])
    } catch {
      return { error: 'Check the percent escapes in the file URL.' }
    }
  } else if (/^(?:[a-z][\w+.-]*:|\/\/|\\\\|[^/\s]+@[^/\s]+:|(?:cd|git|open)\s)/i.test(path)) {
    return { error: local }
  }
  if (!path || path !== path.trim() || controls.test(path)) return { error: single }
  return { path }
}

export function Repo({ close, openProject, act, projects, blank = false }: Props) {
  const [standalone, setStandalone] = useState(blank)
  const [name, setName] = useState('')
  const [cwd, setCwd] = useState('')
  const [base, setBase] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const status = useId()
  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/cwd', { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : undefined))
      .then((x) => {
        if (typeof x?.cwd === 'string') setBase(x.cwd)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [])

  const parsed = repositoryPath(cwd)
  const preview = 'path' in parsed && parsed.path !== cwd ? parsed.path : undefined
  const recent = projects
    .filter(
      (p): p is Project & { cwd: string } =>
        !p.demo && !!p.cwd && !!p.id && p.cwd === p.cwd.trim() && !controls.test(p.cwd),
    )
    .sort((a, b) => (b.events[0]?.at || 0) - (a.events[0]?.at || 0))
    .slice(0, 5)

  function change(value: string) {
    setError('')
    setCwd(value)
  }

  async function create() {
    const picker = form.current
    if (!picker || busy || !name.trim()) return
    setBusy(true)
    setError('')
    try {
      const id = await act('createWorkspace', { name: name.trim() })
      if (!id || typeof id !== 'string') throw new Error('Could not confirm this project.')
      if (picker.isConnected) openProject(id)
    } catch (reason) {
      if (picker.isConnected)
        setError(reason instanceof Error ? reason.message : 'Could not create this project.')
    } finally {
      if (picker.isConnected) setBusy(false)
    }
  }

  async function submit(target: ReturnType<typeof repositoryPath>, expected?: string) {
    const picker = form.current
    if (busy || !picker) return
    if ('error' in target) {
      setError(target.error)
      input.current?.focus()
      return
    }
    setError('')
    try {
      setBusy(true)
      const key = await act('open', { cwd: target.path, ...(expected && { expectedProject: expected }) })
      if (!picker.isConnected) return
      if (!key || typeof key !== 'string' || (expected && expected !== key))
        throw new Error('This folder now resolves to another repository. Check the path before opening it.')
      openProject(key)
    } catch (reason) {
      if (!picker.isConnected) return
      setError(reason instanceof Error ? reason.message : 'Could not open this repository.')
      input.current?.focus()
    } finally {
      if (picker.isConnected) setBusy(false)
    }
  }

  return (
    <form
      ref={form}
      className="utility repo-picker"
      onSubmit={(event) => {
        event.preventDefault()
        if (standalone) void create()
        else void submit(parsed)
      }}
    >
      <h2>
        <FolderOpen size={20} />
        {standalone ? 'New project' : 'Open repository'}
        <button
          type="button"
          className="icon-btn"
          aria-label={standalone ? 'Close project picker' : 'Close repository picker'}
          onClick={close}
        >
          <X size={18} />
        </button>
      </h2>
      <div className="seg" role="group" aria-label="Project type">
        <button
          type="button"
          disabled={busy}
          className={standalone ? 'chosen' : ''}
          aria-pressed={standalone}
          onClick={() => {
            setError('')
            setStandalone(true)
          }}
        >
          No repository
        </button>
        <button
          type="button"
          disabled={busy}
          className={!standalone ? 'chosen' : ''}
          aria-pressed={!standalone}
          onClick={() => {
            setError('')
            setStandalone(false)
          }}
        >
          Git repository
        </button>
      </div>
      {standalone ? (
        <>
          <label>
            Project name
            <input
              autoFocus
              required
              maxLength={100}
              autoComplete="off"
              readOnly={busy}
              value={name}
              aria-describedby={status}
              placeholder="e.g. Customer research"
              onChange={(e) => {
                setError('')
                setName(e.target.value)
              }}
            />
          </label>
          <div className="repo-hint" role="status" id={status} data-error={!!error}>
            {error || 'Organize conversations, tasks and shared findings. No folder or Git setup needed.'}
          </div>
          <div className="ends">
            <button className="btn" type="button" onClick={close}>
              {busy ? 'Dismiss' : 'Cancel'}
            </button>
            <button disabled={busy || !name.trim()} className="btn primary">
              {busy ? 'Creating…' : 'Create project'}
            </button>
          </div>
        </>
      ) : (
        <>
          <label>
            Repository path
            <input
              ref={input}
              autoFocus
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="~/Projects/my-app"
              value={cwd}
              readOnly={busy}
              aria-describedby={status}
              aria-invalid={!!error}
              onChange={(event) => change(event.target.value)}
              onPaste={(event) => {
                // Single-line inputs strip newlines and could join two different paths.
                const text = event.clipboardData.getData('text/plain')
                if (!busy && controls.test(text.trim())) {
                  event.preventDefault()
                  change('')
                  setError(single)
                }
              }}
              required
            />
          </label>
          <div className="repo-hint" role="status" id={status} data-error={!!error}>
            {error ||
              (preview ? (
                <>
                  Local path · <bdi dir="ltr">{preview}</bdi>
                </>
              ) : (
                'Paste a local Git folder path or file URL. Quotes are fine.'
              ))}
          </div>
          {base && (
            <button
              className="quick-path"
              type="button"
              disabled={busy}
              onClick={() => {
                change(base)
                input.current?.focus()
              }}
            >
              <Folder size={17} />
              Use current folder<small dir="ltr">{base}</small>
            </button>
          )}
          <div className="ends">
            <button className="btn" type="button" onClick={close}>
              {busy ? 'Dismiss' : 'Cancel'}
            </button>
            <button disabled={!cwd.trim() || busy} className="btn primary">
              {busy ? 'Opening…' : 'Open repository'}
            </button>
          </div>
          {recent.length > 0 && (
            <section aria-label="Recently active repositories" className="repo-recent">
              <h3>
                <History size={15} />
                Recently active
              </h3>
              {recent.map((project) => (
                <button
                  type="button"
                  disabled={busy}
                  key={project.id}
                  onClick={() => {
                    change(project.cwd)
                    void submit(repositoryPath(project.cwd), project.id)
                  }}
                >
                  <span>
                    <strong>{project.name}</strong>
                    <small dir="ltr">{project.cwd}</small>
                  </span>
                  <ArrowUpRight size={16} />
                </button>
              ))}
            </section>
          )}
        </>
      )}
    </form>
  )
}
