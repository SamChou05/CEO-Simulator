import { noCheckout } from '../server/agent-modules.mjs'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Columns2,
  Copy,
  FileCode2,
  FileDiff,
  FileMinus2,
  FilePlus2,
  FileQuestion,
  FileSymlink,
  FileWarning,
  FolderGit2,
  GitBranch,
  GitCompare,
  LoaderCircle,
  MessagesSquare,
  Plus,
  RefreshCw,
  Search,
  TriangleAlert,
  WrapText,
  X,
} from 'lucide-react'
import type { Action, DetailProps, ChangedFile } from './types'
import { Avatar } from './Avatar'
import { InlineReview, ReviewBoard, useReview } from './GitReview'
import { quote, safeReviewPath } from './gitReviewDraft'
import { canJump, jumpPanel, type CurrentLine } from './GitJump'
import { useGitAsk } from './GitAsk'
import { WorktreeComparison } from './WorktreeComparison'
import { questionDraft, type ChangeLine, type Question } from './gitQuestion'
import { terminalTarget } from './terminal/location'
import { relativeFile } from './files/shortcuts'
import './git.css'
import './GitJump.css'

const groups = {
  conflict: ['Conflicts', FileWarning],
  modified: ['Modified', FileDiff],
  added: ['Added', FilePlus2],
  renamed: ['Renamed', FileCode2],
  deleted: ['Deleted', FileMinus2],
  untracked: ['Untracked', FileQuestion],
} as const
type Base = { value: string; name: string; kind: 'local' | 'remote' | 'commit' }
export type Changes = {
  branch: string
  cwd: string
  files: ChangedFile[]
  truncated?: boolean
  reviewRoot?: string
  revision?: string
  bases?: Base[]
  comparison?: { kind: 'branch' | 'commit'; name: string; revision: string; target?: string }
}
export type Diff = { diff: string; binary?: boolean; truncated?: boolean }
type Result<T> = { key: symbol; value?: T; error?: string }

// Refresh on explicit user actions only. A late response for one file should
// never replace the patch for another file or another agent's checkout.
function useGitRead<T>(
  act: Action,
  action: 'changes' | 'diff',
  worker: string,
  revision: number,
  base: string,
  target: string,
  path?: string,
  reviewRoot?: string,
) {
  // Returning to a file or checkout before the intervening read finishes
  // starts a new visit. Its old result is no longer safe to act on.
  const key = useMemo(() => Symbol(action), [action, worker, revision, base, target, path, reviewRoot])
  const [data, setData] = useState<Result<T>>()
  const api = useRef(act)
  api.current = act
  useEffect(() => {
    if (action === 'diff' && !path) return
    let current = true
    api.current(action, { worker, path, base, target, ...(reviewRoot && { reviewRoot }) }).then(
      (value) => {
        if (current) setData({ key, value })
      },
      (error) => {
        if (current) setData({ key, error: error.message || 'Unable to read changes.' })
      },
    )
    return () => {
      current = false
    }
  }, [action, key, base, target, path, revision, worker, reviewRoot])
  return data?.key === key ? data : undefined
}

const reviewTime = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
})

function Counts({ additions, deletions }: Pick<ChangedFile, 'additions' | 'deletions'>) {
  return (
    <span className="git-counts" aria-label={`${additions} additions, ${deletions} deletions`}>
      <span>+{additions.toLocaleString()}</span>
      <span>−{deletions.toLocaleString()}</span>
    </span>
  )
}

function FilePath({ path }: { path: string }) {
  const i = path.lastIndexOf('/') + 1
  return (
    <span className="git-path" title={path}>
      {i > 0 && <span>{path.slice(0, i)}</span>}
      <strong>{path.slice(i)}</strong>
    </span>
  )
}
function CopyPath({ path }: { path: string }) {
  const [message, setMessage] = useState('')
  useEffect(() => {
    if (message) {
      const timer = setTimeout(() => setMessage(''), 1800)
      return () => clearTimeout(timer)
    }
  }, [message])
  async function copy() {
    try {
      await navigator.clipboard.writeText(path)
      setMessage('Path copied')
    } catch {
      setMessage('Clipboard unavailable')
    }
  }
  return (
    <button className="icon-btn git-copy" onClick={copy} aria-label="Copy file path" title="Copy file path">
      {message === 'Path copied' ? <Check size={15} /> : <Copy size={15} />}
      {message && <span role="status">{message}</span>}
    </button>
  )
}

function Notice({
  title,
  hint,
  retry,
  loading,
}: {
  title: string
  hint?: string
  retry?: () => void
  loading?: boolean
}) {
  const Icon = loading
    ? LoaderCircle
    : retry
      ? TriangleAlert
      : title === 'No changes'
        ? CircleCheck
        : FileDiff
  return (
    <div role={retry ? 'alert' : 'status'} className="git-notice">
      <Icon size={26} className={loading ? 'git-spin' : ''} />
      <h3>{title}</h3>
      {hint && <p>{hint}</p>}
      {retry && (
        <button className="btn" onClick={retry}>
          <RefreshCw size={14} />
          Try again
        </button>
      )}
    </div>
  )
}

function readPatch(diff: string) {
  const rows: ChangeLine[] = []
  let before = 0,
    after = 0,
    inHunk = false
  for (const line of diff.replace(/\r?\n$/, '').split(/\r?\n/)) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (header) {
      before = Number(header[1])
      after = Number(header[2])
      inHunk = true
      rows.push({ kind: 'hunk', text: line })
    } else if (line.startsWith('diff --git ')) {
      inHunk = false
    } else if (!inHunk && /^(old|new) mode /.test(line)) {
      rows.push({ kind: 'note', text: line })
    } else if (inHunk) {
      if (line.startsWith('+')) rows.push({ kind: 'add', text: line.slice(1), after: after++ })
      else if (line.startsWith('-')) rows.push({ kind: 'remove', text: line.slice(1), before: before++ })
      else if (line.startsWith(' '))
        rows.push({ kind: 'context', text: line.slice(1), before: before++, after: after++ })
      else rows.push({ kind: 'note', text: line })
    }
  }
  // Mode-only changes and combined merge diffs can have no unified hunks.
  if (!rows.length && diff.trim()) {
    for (const line of diff.trimEnd().split(/\r?\n/)) rows.push({ kind: 'note', text: line })
  }
  return rows
}
function Patch({
  value,
  file,
  wrap,
  review,
  jump,
  ask,
}: {
  jump?: (line: CurrentLine) => void
  ask?: (question: Question) => void
  value: Diff
  file: ChangedFile
  wrap: boolean
  review: ReturnType<typeof useReview>
}) {
  const rows = useMemo(() => readPatch(value.diff), [value.diff])
  const [limit, setLimit] = useState(800)
  const question = useGitAsk(rows, limit, ask)
  if (!rows.length && !value.truncated)
    return (
      <Notice title="No text changes" hint="This file may be empty, moved, or have different permissions." />
    )
  return (
    <div
      className={'git-diff' + (wrap ? ' git-wrap' : '')}
      tabIndex={0}
      aria-label={'Diff for ' + file.path}
      onKeyDown={question.escape}
    >
      <div className="git-lines">
        {rows.slice(0, limit).map((line, index) => (
          <div
            key={index}
            className={'git-line git-' + line.kind}
            data-ask={question.includes(index) || undefined}
          >
            {line.kind !== 'hunk' && line.kind !== 'note' && (
              <>
                <span className="git-before" aria-hidden="true">
                  {line.before}
                </span>
                {jump && line.after ? (
                  <button
                    className="git-after"
                    aria-label={'Open line ' + line.after + ' in Files'}
                    title={'Open line ' + line.after + ' in Files'}
                    onClick={() => jump({ after: line.after!, text: line.text })}
                  >
                    {line.after}
                  </button>
                ) : (
                  <span className="git-after" aria-hidden="true">
                    {line.after}
                  </span>
                )}
                <span className="git-sign" aria-hidden="true">
                  {line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ''}
                </span>
              </>
            )}
            {line.kind === 'hunk' && question.header(index)}
            <span className="git-text" data-row={(line.before || line.after) && index}>
              {line.text}
            </span>
            {line.kind === 'hunk' && question.options(index)}
            {(line.after || line.before) && (
              <InlineReview
                key={JSON.stringify([review.scope, file.oldPath, line.before, line.after, line.text])}
                review={review}
                anchor={{
                  path: file.path,
                  previousPath: file.oldPath,
                  side: line.after ? 'current' : 'base',
                  number: (line.after || line.before)!,
                  text: line.text,
                }}
              />
            )}
          </div>
        ))}
      </div>
      {rows.length > limit && (
        <button className="btn git-more" onClick={() => setLimit(limit + 800)}>
          <ChevronDown size={15} />
          Show {Math.min(800, rows.length - limit)} more lines
        </button>
      )}
      {value.truncated && rows.length <= limit && (
        <div className="git-limit">
          <TriangleAlert size={14} />
          Only part of this diff is available. Open the checkout to review all changes.
        </div>
      )}
    </div>
  )
}

function stage(file: ChangedFile, comparing = false) {
  if (file.status === 'untracked') return 'Untracked'
  if (file.status === 'conflict') return 'Conflict'
  if (!file.staged && !file.unstaged) return 'Committed'
  if (comparing) return 'Includes local edits'
  return file.staged ? (file.unstaged ? 'Staged & unstaged' : 'Staged') : 'Unstaged'
}

export function Git({ p, panel, act, close, open, snapshot, foreground }: DetailProps) {
  const [comparing, setComparing] = useState(false)
  const compareButton = useRef<HTMLButtonElement>(null)
  const initial = p.workers.find((w) => w.id === panel.worker)
  const [worker, setWorker] = useState(initial?.cwd ? initial.id : '')
  // Shared Git reads use '', but a jump from an agent's review still belongs to that agent.
  const [sharedOwner] = useState(initial?.cwd ? '' : panel.worker || '')
  const jumpOwner = worker || sharedOwner
  const [path, setPath] = useState(panel.file || '')
  const [filter, setFilter] = useState('')
  const [revision, setRevision] = useState(0)
  const [base, setBase] = useState(panel.source || '')
  const [target, setTarget] = useState(panel.target || '')
  const [wrap, setWrap] = useState(() => window.innerWidth < 700)
  const selected = p.workers.find((w) => w.id === worker)
  const isolated = p.workers.filter((w) => w.cwd)
  const shared = p.workers.filter((w) => !w.archived && !w.cwd && !noCheckout(w))
  const assignee = selected
    ? selected.archived
      ? isolated.find((w) => !w.archived && w.cwd === selected.cwd)
      : selected
    : shared.find((w) => w.id === panel.worker) || shared[0]
  const needsRestore = !!worker && !assignee
  const result = useGitRead<Changes>(act, 'changes', worker, revision, base, target)
  const changes = result?.value
  const branch = changes?.branch || selected?.branch || p.branch
  const comparison = changes?.comparison
  const bases = changes?.bases || []
  const lastBases = useRef<Base[]>([])
  if (changes) lastBases.current = bases
  const checkoutPath = changes?.cwd || (worker ? selected?.cwd : p.cwd)
  const checkout = selected?.cwd || p.cwd || 'demo'
  const originalCheckout = checkout === (initial?.cwd || p.cwd || 'demo')
  const range =
    originalCheckout && panel.source && panel.target
      ? panel.source.slice(0, 8) + ' → ' + panel.target.slice(0, 8)
      : ''
  const scope = target
    ? 'Run commits · ' + range + ' · Excludes local edits'
    : comparison
      ? (comparison.kind === 'branch' ? 'Merge base with ' + comparison.name + ' · ' : 'Commit ') +
        comparison.revision.slice(0, 8) +
        ' through current files'
      : p.demo
        ? 'Example changes'
        : changes?.revision
          ? 'Local changes from HEAD · ' + changes.revision.slice(0, 8)
          : 'Local changes'
  const review = useReview(
    'relay:review:' + JSON.stringify([p.id, checkout, assignee?.id, branch, base, target]),
    branch + ' · ' + scope,
    changes?.reviewRoot,
  )
  const files = changes?.files || []
  const groupsShown = useMemo(() => {
    const query = filter.trim().toLowerCase()
    const matching = files.filter(
      (f) => f.path.toLowerCase().includes(query) || f.oldPath?.toLowerCase().includes(query),
    )
    return Object.entries(groups)
      .map(([key, [label, Icon]]) => ({
        key,
        label,
        Icon,
        items: matching.filter((f) => f.status === key),
      }))
      .filter((g) => g.items.length)
  }, [files, filter])
  const shown = groupsShown.flatMap((g) => g.items)
  const index = Math.max(
    0,
    shown.findIndex((f) => f.path === path),
  )
  const file = shown[index]
  const patch = useGitRead<Diff>(
    act,
    'diff',
    worker,
    revision,
    comparison?.revision || base,
    target,
    file?.binary ? undefined : file?.path,
    changes?.reviewRoot,
  )
  const diff = patch?.value
  const { book } = review
  const [copyId, selectCopy] = useState('')
  const [discardVersion, confirmDiscard] = useState('')
  const copy = book.copies.find((row) => row.id === copyId) ?? book.copies[0]
  function restoreReview() {
    if (!changes || !copy) return
    const rows = new Map<string, ChangeLine[]>()
    let latest: Changes | undefined
    void book.open(copy, async (note) => {
      latest ??= await act('changes', { worker, base, target, reviewRoot: changes.reviewRoot })
      if (
        !latest ||
        latest.reviewRoot !== changes.reviewRoot ||
        latest.branch !== changes.branch ||
        latest.revision !== changes.revision ||
        latest.comparison?.revision !== comparison?.revision
      )
        throw new Error('Refresh this comparison first.')
      if (
        note.scope !== review.scope ||
        !latest.files.some((f) => f.path === note.path && f.oldPath === note.previousPath)
      )
        return
      if (!rows.has(note.path)) {
        const value: Diff = await act('diff', {
          worker,
          path: note.path,
          base: comparison?.revision || base,
          target,
          reviewRoot: changes.reviewRoot,
        })
        rows.set(note.path, readPatch(value.diff))
      }
      return rows
        .get(note.path)
        ?.find((row) =>
          note.side === 'current' ? row.after === note.number : !row.after && row.before === note.number,
        )?.text
    })
  }
  const eligible = useMemo(
    () =>
      !!(
        changes &&
        file &&
        diff &&
        !!worker === !!p.workers.find((w) => w.id === jumpOwner)?.cwd &&
        canJump(p, jumpOwner, changes, file, diff, base, target)
      ),
    [p, worker, jumpOwner, changes, file, diff, base, target],
  )
  const available =
    eligible && (!snapshot || snapshot.projects.filter((item) => item.id === p.id).length === 1)
  const candidate =
    !jumpOwner && assignee?.provider === 'claude' ? shared.find((w) => w.provider !== 'claude') : assignee
  const reviewer =
    available &&
    changes &&
    candidate &&
    candidate.provider !== 'claude' &&
    safeReviewPath(file.path) &&
    (!file.oldPath || relativeFile(file.oldPath)) &&
    terminalTarget(p, candidate.id, { root: p.cwd, cwd: changes.cwd, branch: changes.branch })
      ? candidate.id
      : undefined
  const [jumpStatus, setJumpStatus] = useState<{ pending?: number | string; error?: string }>()
  const request = useRef(0)
  // A project update may recreate act. Only a real change of destination
  // or leaving the review should retire a pending navigation.
  useLayoutEffect(() => {
    setJumpStatus(undefined)
    return () => {
      request.current++
    }
  }, [
    available,
    comparing,
    foreground,
    p.id,
    p.cwd,
    worker,
    changes,
    diff,
    file,
    base,
    target,
    review.board,
    reviewer,
  ])
  async function jump(line?: CurrentLine, question?: Question) {
    const pending = question ? question.mode + ':' + question.line.after : (line?.after ?? 'file')
    if (!available || !changes || !file || !diff || foreground === false || jumpStatus?.pending === pending)
      return
    // A second destination wins even if the first lookup is still pending.
    const token = ++request.current
    const focus = document.activeElement
    const current = () => request.current === token && !document.hidden && document.activeElement === focus
    setJumpStatus({ pending })
    let error: string | undefined
    try {
      const read: Action = (type, data) => {
        if (!current()) throw new Error()
        return act(type, data)
      }
      const next = await jumpPanel(p, jumpOwner, changes, file, diff, read, line, base)
      if (!current()) return
      if (!question) return open(next)
      if (!reviewer) return
      const task = await questionDraft(
        read,
        p,
        {
          worker,
          assignee: reviewer,
          state: changes,
          file,
          base,
          patch: diff.diff,
          verified: next,
        },
        question,
      )
      if (current()) open(task)
    } catch (reason) {
      if (current())
        error =
          (reason instanceof Error && reason.message) || 'Could not verify the current file. Refresh Changes.'
    } finally {
      if (request.current === token) setJumpStatus(error ? { error } : undefined)
    }
  }
  const totals = files.reduce(
    (sum, f) => ({
      additions: sum.additions + f.additions,
      deletions: sum.deletions + f.deletions,
    }),
    { additions: 0, deletions: 0 },
  )
  const refresh = () => setRevision((r) => r + 1)
  const activeRow = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: 'nearest' })
  }, [file?.path])
  const busy = !result || (file && !file.binary && !patch)
  function pickCheckout(id: string) {
    setWorker(id)
    setBase('')
    setTarget('')
    lastBases.current = []
    review.showBoard(false)
    setPath('')
    setFilter('')
  }
  function task() {
    if (!changes || !file) return
    // A branch name or filename can resemble instructions. Keep Git metadata
    // in the review reference and use only the resolved commits for a run.
    const details = {
      Path: file.path,
      'Previous path': file.oldPath,
      Checkout: changes.cwd,
      Branch: changes.branch,
      Scope: scope,
      'Base ref': comparison?.kind === 'branch' ? base : undefined,
      Base: comparison?.revision,
      Target: comparison?.target,
      HEAD: comparison?.target ? undefined : changes.revision,
      Status: file.status,
      Stage: stage(file, !!comparison),
    }
    open({
      kind: 'task',
      file: safeReviewPath(file.path) ? file.path : undefined,
      worker: assignee?.id,
      evidenceKind: 'review',
      contextDraft: Object.entries(details)
        .flatMap(([label, value]) => (value ? [label + ' ' + quote(value)] : []))
        .join('\n'),
    })
  }
  const counts = (
    <span className="git-totals">
      {files.length} {files.length === 1 ? 'file' : 'files'}
      <Counts {...totals} />
    </span>
  )
  // Keep the review mounted, including any unfinished inline comment and scroll position.
  const reviewView = (
    <section className="git-view" hidden={comparing}>
      <div className="git-head">
        <span className="git-symbol">
          <GitCompare size={19} />
        </span>
        <div className="git-heading">
          <h2>Git changes</h2>
          <div title={changes?.cwd || selected?.cwd || p.cwd}>
            <span>{p.name}</span>
            {branch && (
              <>
                <GitBranch size={12} />
                <span title={branch}>{branch}</span>
              </>
            )}
          </div>
        </div>
        <div className="git-checkout">
          {selected ? <Avatar agent={selected} size={20} /> : <FolderGit2 size={15} />}
          <select
            aria-label="Checkout"
            title={changes?.cwd}
            value={worker}
            onChange={(e) => pickCheckout(e.target.value)}
          >
            <option value="">Shared checkout</option>
            {!!isolated.length && (
              <optgroup label="Isolated checkouts">
                {isolated.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                    {w.archived ? ' (archived)' : ''}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <ChevronDown size={14} />
        </div>
        <button
          className="icon-btn"
          onClick={refresh}
          title="Refresh changes"
          aria-label="Refresh changes"
          disabled={busy}
        >
          <RefreshCw size={16} className={busy ? 'git-spin' : ''} />
        </button>
        <button className="icon-btn" onClick={close} title="Close" aria-label="Close Git changes">
          <X size={18} />
        </button>
      </div>
      {!p.demo && checkoutPath && (
        <div className="git-active-path">
          {changes?.cwd ? 'Checkout' : 'Requested checkout'}
          <code dir="ltr">{checkoutPath}</code>
        </div>
      )}
      <div className="git-compare">
        {p.demo ? (
          <span>Example checkout</span>
        ) : (
          <label>
            Compare
            <select
              aria-label="Comparison base"
              value={target ? 'run' : base}
              onChange={(e) => {
                const run = e.target.value === 'run'
                setBase(run ? panel.source! : e.target.value)
                setTarget(run ? panel.target! : '')
                setFilter('')
                review.showBoard(false)
              }}
            >
              <option value="">Local changes</option>
              {range && <option value="run">Run commits · {range}</option>}
              {originalCheckout && panel.source && (
                <option value={panel.source}>Since run start · {panel.source.slice(0, 8)}</option>
              )}
              {base && base !== panel.source && !lastBases.current.some((b) => b.value === base) && (
                <option value={base}>{base.slice(0, 8)} · Starting commit</option>
              )}
              {(['local', 'remote', 'commit'] as const).map((kind) => {
                const list = lastBases.current.filter(
                  (b) => b.kind === kind && (!originalCheckout || b.value !== panel.source),
                )
                return list.length ? (
                  <optgroup
                    key={kind}
                    label={
                      kind === 'local'
                        ? 'Local branches'
                        : kind === 'remote'
                          ? 'Remote tracking branches'
                          : 'Recent commits'
                    }
                  >
                    {list.map((b) => (
                      <option key={b.value} value={b.value}>
                        {b.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null
              })}
            </select>
          </label>
        )}
        <span className="git-scope" title={scope}>
          {changes && (base ? scope : 'Staged, unstaged and untracked files')}
        </span>
        {!p.demo && p.cwd && isolated.some((w) => w.cwd !== p.cwd) && (
          <button
            className="btn git-worktrees"
            aria-label="Compare worktrees"
            title="Compare current files in two worktrees"
            ref={compareButton}
            onClick={() => setComparing(true)}
          >
            <Columns2 size={15} aria-hidden="true" />
            <span>Worktrees</span>
          </button>
        )}
        <button
          className="btn"
          disabled={!changes && !review.board}
          onClick={() => review.showBoard(!review.board)}
          aria-pressed={review.board}
          aria-description={review.pending.size ? 'Includes unfinished comments' : undefined}
        >
          <MessagesSquare size={15} />
          Review{review.notes.length > 0 && <span>{review.notes.length}</span>}
        </button>
      </div>
      {changes &&
        (book.status !== 'ready' || book.error || (copy && !book.notes.length && !book.pending.size)) && (
          <div className="git-recovery">
            {book.status === 'private' ? (
              <span role="status">Some comments can’t be saved for restart. Copy them before quitting.</span>
            ) : book.status === 'failed' ? (
              <>
                <span role="alert">Couldn’t save the review. Keep this window open.</span>
                <button className="btn" onClick={() => book.save()}>
                  Retry save
                </button>
              </>
            ) : book.error ? (
              <>
                <span role="alert">{book.error}</span>
                <button className="btn" onClick={book.scan}>
                  Refresh reviews
                </button>
              </>
            ) : (
              copy && (
                <>
                  <span>Saved review</span>
                  {book.copies.length > 1 ? (
                    <select
                      aria-label="Saved review"
                      disabled={book.busy}
                      value={copy.id}
                      onChange={(event) => selectCopy(event.target.value)}
                    >
                      {book.copies.map((row, i) => (
                        <option key={row.id} value={row.id}>
                          {i + 1} · {row.entries[0].path} · {reviewTime.format(row.updated)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span>
                      {copy.entries[0].path} · {reviewTime.format(copy.updated)}
                    </span>
                  )}
                  {discardVersion === copy.version ? (
                    <>
                      <button className="btn" disabled={book.busy} onClick={() => confirmDiscard('')}>
                        Keep review
                      </button>
                      <button className="btn" disabled={book.busy} onClick={() => void book.open(copy)}>
                        Confirm discard
                      </button>
                    </>
                  ) : (
                    <div key={copy.version}>
                      <button className="btn" disabled={book.busy} onClick={restoreReview}>
                        Restore review
                      </button>
                      <button
                        className="btn"
                        disabled={book.busy}
                        onClick={() => confirmDiscard(copy.version)}
                      >
                        Discard saved review
                      </button>
                    </div>
                  )}
                </>
              )
            )}
          </div>
        )}
      {review.board && changes ? (
        <ReviewBoard
          review={review}
          assignee={assignee?.name}
          disabled={needsRestore}
          draft={() => review.draft(open, assignee?.id)}
        />
      ) : !result ? (
        <Notice loading title="Reading changes…" />
      ) : result.error ? (
        <Notice title="Couldn’t read this checkout" hint={result.error} retry={refresh} />
      ) : !files.length ? (
        <Notice
          title="No changes"
          hint={
            target
              ? 'The recorded commits have identical files.'
              : comparison
                ? 'This checkout matches the selected base.'
                : 'This checkout has no staged, unstaged, or untracked files.'
          }
        />
      ) : (
        <div className="git-main">
          <section className="git-rail" aria-label="Changed files">
            <div className="git-summary">
              {counts}
              {changes?.truncated && (
                <div className="git-limit">
                  <TriangleAlert size={14} />
                  File or line totals may be incomplete.
                </div>
              )}
              <div className="git-filter">
                <Search size={14} />
                <input
                  aria-label="Filter changed files"
                  placeholder="Filter files…"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
                {filter && (
                  <button onClick={() => setFilter('')} aria-label="Clear filter">
                    <X size={14} />
                  </button>
                )}
              </div>
            </div>
            <div className="git-files">
              {groupsShown.map(({ key, label, items, Icon }) => (
                <section key={key}>
                  <h3>
                    {label} <span>{items.length}</span>
                  </h3>
                  {items.map((f) => (
                    <button
                      key={f.path}
                      className="git-file"
                      aria-pressed={f === file}
                      ref={f === file ? activeRow : undefined}
                      onClick={() => setPath(f.path)}
                      title={f.path + ' · ' + stage(f, !!comparison)}
                    >
                      <Icon size={15} />
                      <span className="git-filename">
                        <strong>{f.path.split('/').pop()}</strong>
                        <span>{f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : './'}</span>
                      </span>
                      {review.notes.some((n) => n.path === f.path) && (
                        <MessagesSquare size={14} aria-label="Has feedback" />
                      )}
                      {f.binary ? <span>Binary</span> : <Counts {...f} />}
                    </button>
                  ))}
                </section>
              ))}
            </div>
          </section>
          {!file ? (
            <div className="git-clear">
              <Notice title="No matching files" hint="Try a different filename or folder." />
              <button className="btn" onClick={() => setFilter('')}>
                Clear filter
              </button>
            </div>
          ) : (
            <section className="git-preview">
              <div className="git-mobile-files">
                <select aria-label="Changed file" value={file.path} onChange={(e) => setPath(e.target.value)}>
                  {groupsShown.map((g) => (
                    <optgroup key={g.key} label={g.label}>
                      {g.items.map((f) => (
                        <option key={f.path} value={f.path}>
                          {f.path}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                {counts}
              </div>
              <div className="git-tools">
                <div className="git-meta">
                  <div>
                    <FilePath path={file.path} />
                    <CopyPath key={file.path} path={file.path} />
                  </div>
                  <div>
                    <span>{stage(file, !!comparison)}</span>
                    {file.oldPath && (
                      <span className="git-old" title={file.oldPath}>
                        from {file.oldPath}
                      </span>
                    )}
                    {!file.binary && <Counts {...file} />}
                  </div>
                </div>
                {available && (
                  <button
                    className="btn git-open-source"
                    aria-label="Open in Files"
                    aria-busy={!!jumpStatus?.pending}
                    title="Open the current file. Select a line number on the right to jump to that line."
                    onClick={() => jump()}
                  >
                    <FileSymlink size={15} />
                    <span>Open in Files</span>
                  </button>
                )}
                <button
                  className="icon-btn git-wrap-btn"
                  title="Wrap lines"
                  aria-label="Wrap lines"
                  aria-pressed={wrap}
                  onClick={() => setWrap(!wrap)}
                  disabled={file.binary}
                >
                  <WrapText size={16} />
                </button>
                <button
                  className="btn primary"
                  onClick={task}
                  disabled={needsRestore}
                  title={
                    needsRestore
                      ? 'Restore this agent to assign work in its checkout'
                      : 'Create a task for this file'
                  }
                >
                  <Plus size={15} />
                  New task
                </button>
              </div>
              {jumpStatus?.error && (
                <div className="git-limit git-jump-alert" role="alert">
                  {jumpStatus.error}
                </div>
              )}
              {file.binary || patch?.value?.binary ? (
                <Notice title="Binary file" hint="Git can’t display a text diff for this file." />
              ) : !patch ? (
                <Notice loading title="Loading diff…" />
              ) : patch.error ? (
                <Notice title="Couldn’t read this file" hint={patch.error} retry={refresh} />
              ) : (
                patch.value && (
                  <Patch
                    key={JSON.stringify([file.path, changes?.reviewRoot, book.generation])}
                    value={patch.value}
                    file={file}
                    wrap={wrap}
                    review={review}
                    jump={available ? jump : undefined}
                    ask={reviewer ? (question) => jump(question.line, question) : undefined}
                  />
                )
              )}
              <div className="git-footer">
                <span>
                  {jumpStatus?.pending
                    ? 'Checking current file…'
                    : needsRestore
                      ? 'Archived agent'
                      : review.temporary
                        ? 'Review can’t be saved locally'
                        : review.pending.size
                          ? 'Unfinished comments in Review'
                          : target
                            ? 'Whole checkout · Committed only'
                            : base
                              ? 'Committed + local changes'
                              : available
                                ? 'Underlined numbers open in Files'
                                : 'Comment beside a line to review'}
                </span>
                {changes?.truncated && (
                  <span role="status" className="git-mobile-limit">
                    Partial totals
                  </span>
                )}
                <button
                  className="icon-btn"
                  title="Previous file"
                  aria-label="Previous file"
                  disabled={index === 0}
                  onClick={() => setPath(shown[index - 1].path)}
                >
                  <ChevronLeft size={16} />
                </button>
                {index + 1} of {shown.length}
                <button
                  className="icon-btn"
                  title="Next file"
                  aria-label="Next file"
                  disabled={index === shown.length - 1}
                  onClick={() => setPath(shown[index + 1].path)}
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </section>
          )}
        </div>
      )}
    </section>
  )
  return (
    <>
      {reviewView}
      {comparing && (
        <WorktreeComparison
          p={p}
          act={act}
          worker={worker}
          initialPath={file?.path}
          close={close}
          back={() => {
            setComparing(false)
            requestAnimationFrame(() => compareButton.current?.focus({ preventScroll: true }))
          }}
        />
      )}
    </>
  )
}
