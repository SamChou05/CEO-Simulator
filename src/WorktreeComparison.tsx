import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowLeftRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  FileDiff,
  FolderGit2,
  GitBranch,
  LoaderCircle,
  RefreshCw,
  X,
} from 'lucide-react'
import { Avatar } from './Avatar'
import type { Action, Project } from './types'
import { relativeFile } from './files/shortcuts'
import { checkouts, worktreeChanges, type Side } from './worktreeReads'
import { compareLines, withContext } from './worktreeLines'
import './worktree-comparison.css'

type Props = {
  p: Project
  act: Action
  worker: string
  initialPath?: string
  close: () => void
  back: () => void
}
type Catalog = Awaited<ReturnType<typeof worktreeChanges>>

function Line({ number, text, sign }: { number?: number; text?: string; sign: string }) {
  if (!number || text === undefined) return <div className="wt-gap" />
  const ending = text.endsWith('\r\n')
    ? 'CRLF'
    : text.endsWith('\r')
      ? 'CR'
      : text.endsWith('\n')
        ? ''
        : 'No newline'
  return (
    <div className="wt-cell" data-change={sign || undefined}>
      <span>{number}</span>
      <span>{sign}</span>
      <code>
        {text.replace(/(\r\n?|\n)$/, '')}
        {ending && sign && <small>{ending}</small>}
      </code>
    </div>
  )
}

function ComparisonLines({ sides, path }: { sides: Side[]; path: string }) {
  const [limit, setLimit] = useState(500)
  const [full, setFull] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const [a, b] = sides.map((s) => s.source)
  const complete = a && b && !a.truncated && !b.truncated
  const diff = useMemo(() => compareLines(a?.text || '', b?.text || ''), [a, b])
  const different = !!(diff.additions || diff.deletions)
  const context = useMemo(
    () => (complete && different ? withContext(diff.rows) : diff.rows),
    [complete, different, diff],
  )
  const rows = full ? diff.rows : context
  const canExpand = context.length < diff.rows.length
  const summary = !complete ? 'Preview only' : !different ? 'Same text' : 'Differences'
  return (
    <>
      <div className="wt-summary">
        <span role="status">{summary}</span>
        {complete && different && (
          <span
            className="git-counts"
            aria-label={diff.deletions + ' left lines, ' + diff.additions + ' right lines'}
          >
            <span>+{diff.additions}</span>
            <span>−{diff.deletions}</span>
          </span>
        )}
        {canExpand && (
          <button ref={toggle} aria-pressed={full} className="btn" onClick={() => setFull(!full)}>
            <ChevronsUpDown size={14} aria-hidden="true" /> Full file
          </button>
        )}
      </div>
      <div className="wt-source" tabIndex={0} role="region" aria-label={'Side-by-side comparison of ' + path}>
        {(!complete || !a?.text || !b?.text) && (
          <div className="wt-row wt-status">
            {sides.map(({ source, notice, error }, index) => (
              <div key={index} role={error ? 'alert' : 'status'}>
                {error ||
                  notice ||
                  (source?.truncated
                    ? 'Partial file · Showing the beginning only'
                    : source?.text
                      ? 'Current file'
                      : 'Empty file')}
              </div>
            ))}
          </div>
        )}
        {rows.slice(0, limit).map((row, i) =>
          typeof row === 'number' ? (
            <button
              className="wt-fold"
              key={i}
              onClick={() => {
                toggle.current?.focus({ preventScroll: true })
                setFull(true)
              }}
            >
              <ChevronsUpDown size={14} aria-hidden="true" />
              {row.toLocaleString()} unchanged lines
            </button>
          ) : (
            <div key={i} className="wt-row">
              <Line
                number={row.left === undefined ? undefined : row.left + 1}
                text={row.left === undefined ? undefined : diff.left[row.left]}
                sign={complete && row.changed ? '−' : ''}
              />
              <Line
                number={row.right === undefined ? undefined : row.right + 1}
                text={row.right === undefined ? undefined : diff.right[row.right]}
                sign={complete && row.changed ? '+' : ''}
              />
            </div>
          ),
        )}
        {rows.length > limit && (
          <button className="btn git-more" onClick={() => setLimit(limit + 500)}>
            <ChevronDown size={14} aria-hidden="true" />
            Show more lines
          </button>
        )}
      </div>
    </>
  )
}

function PathPicker({
  groups,
  path,
  pick,
}: {
  groups: Catalog['groups']
  path: string
  pick: (s: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const paths = groups.flatMap((g) => g.paths)
  if (path && !paths.includes(path)) paths.unshift(path)
  const index = paths.indexOf(path)
  if (editing || !paths.length)
    return (
      <form
        className="wt-path"
        onSubmit={(e) => {
          e.preventDefault()
          if (relativeFile(value)) {
            pick(value)
            setEditing(false)
          }
        }}
        onKeyDown={(e) => {
          if (editing && e.key === 'Escape') {
            e.preventDefault()
            setEditing(false)
          }
        }}
      >
        <input
          aria-label="Relative file path"
          placeholder="src/app.ts"
          value={value}
          autoFocus={editing}
          onChange={(e) => setValue(e.target.value)}
        />
        <button className="btn" disabled={!relativeFile(value)}>
          Compare
        </button>
        {!!paths.length && (
          <button
            type="button"
            className="icon-btn"
            aria-label="Cancel path"
            onClick={() => setEditing(false)}
          >
            <X size={15} />
          </button>
        )}
      </form>
    )
  return (
    <div className="wt-path">
      <FileDiff size={16} aria-hidden="true" />
      <select
        aria-label="Comparison file"
        title={path}
        value={path}
        onChange={(e) => {
          if (e.target.value) pick(e.target.value)
          else {
            setValue('')
            setEditing(true)
          }
        }}
      >
        <option value="">Enter another path…</option>
        {!groups.some((g) => g.paths.includes(path)) && <option value={path}>{path}</option>}
        {groups.map(
          (group) =>
            group.paths.length > 0 && (
              <optgroup key={group.label} label={group.label}>
                {group.paths.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </optgroup>
            ),
        )}
      </select>
      <button
        className="icon-btn"
        aria-label="Previous comparison file"
        disabled={index <= 0}
        onClick={() => pick(paths[index - 1])}
      >
        <ChevronLeft size={16} />
      </button>
      <span>
        {index + 1} of {paths.length}
      </span>
      <button
        className="icon-btn"
        aria-label="Next comparison file"
        disabled={index === paths.length - 1}
        onClick={() => pick(paths[index + 1])}
      >
        <ChevronRight size={16} />
      </button>
    </div>
  )
}

export function WorktreeComparison({ p, act, worker, initialPath, back, close }: Props) {
  const options = checkouts(p)
  const backButton = useRef<HTMLButtonElement>(null)
  // Retry, file navigation and refresh can remove or disable the focused
  // control. Keep Escape scoped to this view instead of closing the review.
  useLayoutEffect(() => {
    if (document.activeElement === document.body) backButton.current?.focus({ preventScroll: true })
  })
  const [ids, setIds] = useState(() => {
    const first = options.find((o) => o.id === worker)
    const other = options.find((o) => o.id && o.cwd !== first?.cwd) || options[0]
    return [worker, other?.id]
  })
  const [current, pick] = useState(relativeFile(initialPath) ? initialPath : '')
  const [revision, refresh] = useState(0)
  const [result, setResult] = useState<{ key: string; data?: Catalog; error?: string }>()
  const [files, setFiles] = useState<{ key: string; sides: Side[] }>()
  const pair = ids.map((id) => options.find((o) => o.id === id))
  const [left, right] = pair
  const key = JSON.stringify([p.id, p.cwd, revision, pair.map((o) => [o?.id, o?.cwd])])
  const data = result?.key === key ? result.data : undefined
  const error = result?.key === key ? result.error : undefined
  const path = current || data?.groups.find((g) => g.paths.length)?.paths[0] || ''
  const fileKey = JSON.stringify([key, path])
  const sides = files?.key === fileKey ? files.sides : undefined
  const api = useRef(act)
  api.current = act
  useEffect(() => {
    if (!left || !right || left.cwd === right.cwd) return
    let active = true
    worktreeChanges(api.current, left, right).then(
      (data) => {
        if (active) setResult({ key, data })
      },
      (reason) => {
        if (active) setResult({ key, error: reason.message || 'Couldn’t read these worktrees.' })
      },
    )
    return () => {
      active = false
    }
  }, [key])
  useEffect(() => {
    if (!data || !path) return
    let active = true
    const read: Action = (type, payload) => {
      if (!active) throw new Error()
      return api.current(type, payload)
    }
    Promise.all(data.readers.map((load) => load(read, path))).then((sides) => {
      if (active) setFiles({ key: fileKey, sides })
    })
    return () => {
      active = false
    }
  }, [fileKey, data])
  const problem = !left || !right || left.cwd === right.cwd ? 'Choose two different worktrees.' : error
  const busy = !problem && (!data || (path && !sides))
  function choose(next: string[]) {
    pick(path)
    refresh(revision + 1)
    setIds(next)
  }
  return (
    <section
      className="git-view wt-compare"
      aria-label="Compare worktrees"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) {
          e.preventDefault()
          back()
        }
      }}
    >
      <div className="git-head">
        <button
          ref={backButton}
          autoFocus
          className="icon-btn"
          aria-label="Back to Git changes"
          title="Back to Git changes"
          onClick={back}
        >
          <ArrowLeft size={18} />
        </button>
        <div className="git-heading">
          <h2>Compare worktrees</h2>
          <div>Current files with local edits</div>
        </div>
        <button
          className="icon-btn"
          aria-label="Refresh comparison"
          title="Refresh comparison"
          disabled={!!busy}
          onClick={() => {
            pick(path)
            refresh(revision + 1)
          }}
        >
          <RefreshCw size={16} className={busy ? 'git-spin' : ''} />
        </button>
        <button className="icon-btn" aria-label="Close Git changes" title="Close" onClick={close}>
          <X size={18} />
        </button>
      </div>
      <div className="wt-pair wt-row">
        {pair.map((item, i) => {
          const state = data?.states[i]
          const file = state?.files.find((f) => f.path === path)
          return (
            <div key={i} className="wt-side">
              <div className="git-checkout">
                {item?.skin !== undefined ? (
                  <Avatar agent={p.workers.find((w) => w.id === item.id)} size={20} />
                ) : (
                  <FolderGit2 size={15} aria-hidden="true" />
                )}
                <select
                  aria-label={i ? 'Right worktree' : 'Left worktree'}
                  value={item?.id ?? 'missing'}
                  title={item?.label}
                  onChange={(e) => choose(i ? [ids[0], e.target.value] : [e.target.value, ids[1]])}
                >
                  {!item && (
                    <option disabled value="missing">
                      Unavailable
                    </option>
                  )}
                  {options.map((o) => (
                    <option key={o.id} value={o.id} disabled={o.cwd === pair[1 - i]?.cwd}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} aria-hidden="true" />
              </div>
              <code dir="rtl" title={item?.cwd}>
                <bdi dir="ltr">{item?.cwd}</bdi>
              </code>
              {state && (
                <div className="wt-ref">
                  <GitBranch size={13} aria-hidden="true" />
                  <span title={state.branch}>{state.branch}</span>
                  <code title={state.revision && 'HEAD · ' + state.revision}>
                    {state.revision?.slice(0, 8) || 'No commit'}
                  </code>
                  {file && <small title={file.oldPath}>{file.status}</small>}
                </div>
              )}
            </div>
          )
        })}
        <button
          className="btn wt-swap"
          aria-label="Swap worktrees"
          title="Swap worktrees"
          onClick={() => choose([ids[1], ids[0]])}
        >
          <ArrowLeftRight size={15} />
        </button>
      </div>
      {data && (
        <PathPicker
          groups={data.groups}
          path={path}
          pick={(next) => {
            if (next !== path) setFiles(undefined)
            pick(next)
          }}
        />
      )}
      {data?.warning && (
        <div className="wt-warning" role="status">
          {data.warning}
        </div>
      )}
      {problem ? (
        <div className="git-notice" role="alert">
          <h3>Can’t compare worktrees</h3>
          <p>{problem}</p>
          {error && (
            <button className="btn" onClick={() => refresh(revision + 1)}>
              <RefreshCw size={14} />
              Try again
            </button>
          )}
        </div>
      ) : busy ? (
        <div className="git-notice" role="status">
          <LoaderCircle size={24} className="git-spin" />
          {data ? 'Reading files…' : 'Reading worktrees…'}
        </div>
      ) : sides && path ? (
        <ComparisonLines key={fileKey} sides={sides} path={path} />
      ) : (
        <div className="git-notice" role="status">
          <FileDiff size={24} />
          <h3>No changed paths to show</h3>
          <p>Enter a relative path above to compare a file in both worktrees.</p>
        </div>
      )}
    </section>
  )
}
