import { noCheckout } from '../../server/agent-modules.mjs'
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  Copy,
  FolderOpen,
  GitBranch,
  LoaderCircle,
  LayoutPanelLeft,
  PanelsTopLeft,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import type { Action, DetailProps } from '../types'
import { useDockedHandoff } from '../useDockedHandoff'
import { checkoutChanged, validCheckoutId } from '../../server/files/scope.mjs'
import Navigator, { type FileEntry } from './Navigator'
import { filesTarget, selectField } from './paneFocus'
import { locationProblem, type FileLocation } from './location'
import { receiptPaths } from './receiptPath'
import { replyCheckout, replyPath } from './replyPath'
import RepositorySearch, { type SearchHit, type SearchOptions } from './RepositorySearch'
import Source from './Source'
import { FileTabMenu, FileTabs, useFileTabs, type Reading } from './FileTabs'
import { threadTarget } from './threadTask'
import { terminalTarget } from '../terminal/location'
import { FileIntroduction, PinFile, QuickFiles } from './QuickFiles'
import { relativeFile, useFileShortcuts, type LinePin } from './shortcuts'
import { pinTarget } from './quickPins'
import { useVerifiedLines } from './LinePins'
import { ExcerptBar, ExcerptReview } from './ExcerptReview'
import { checkedRead, combine, unchanged, type Preview, type Selection } from './excerpts'
import { assignment, editReference, type Edit } from './edit'
import { currentDrop } from './agentDrop'
import { captureRange, checkoutLifetime, type CapturedExcerpt, type FileEvidence } from './provenance'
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

const receiptSource = {
  back: 'Back to receipt',
  lost: 'The message or checkout changed. Reopen the path from the receipt.',
  stale: 'The checkout changed. Reopen the path from the receipt.',
  title: 'These files may have changed since the message.',
}
const threadSource = {
  back: 'Back to thread',
  lost: 'This thread’s checkout changed or the agent is unavailable. Reopen Files from the thread.',
  stale: 'The checkout changed. Reopen the path from the thread.',
  title: 'Showing the current files in this agent’s checkout. They may have changed since the reply.',
}
const fileSource = (panel: DetailProps['panel']) => (panel.replyPath?.receipt ? receiptSource : threadSource)

export default function Files(props: DetailProps) {
  const { p, panel } = props
  // A direct file request belongs only to the initially requested checkout.
  const [initial, setInitial] = useState(panel.file)
  useEffect(() => setInitial(undefined), [])
  // A lost source target must never fall back to another agent,
  // even if a later snapshot brings back an identical path.
  const destination = panel.diffLocation || panel.terminalLocation
  const checkout = panel.replyPath && replyCheckout(p, panel.worker)
  const address = panel.replyPath && checkout && replyPath(panel.replyPath.address, checkout.root)
  const origin = panel.replyPath?.receipt
  const receipt = origin && receiptPaths(p, origin.id)
  const pin = panel.filePin
  const mismatch =
    (!!panel.replyPath &&
      (!checkout ||
        checkout.target !== panel.replyPath.target ||
        (origin &&
          (!receipt ||
            receipt.receipt.identity !== origin.identity ||
            receipt.sender !== panel.worker ||
            !receipt.parts.some((part) => part.ref?.address === panel.replyPath?.address))) ||
        !address ||
        address.path !== panel.file ||
        (props.snapshot && props.snapshot.projects.filter((item) => item.id === p.id).length !== 1))) ||
    (!!panel.threadTask && panel.threadTask.target !== threadTarget(p, panel.worker)) ||
    (!!pin &&
      (pin.scope !== pinTarget(p, panel.worker)?.scope ||
        pin.path !== panel.file ||
        (props.snapshot && props.snapshot.projects.filter((item) => item.id === p.id).length !== 1))) ||
    (!!destination &&
      (destination.target !== terminalTarget(p, panel.worker) ||
        (panel.diffLocation?.path || destination.location?.path) !== panel.file ||
        !validCheckoutId(destination.checkoutId) ||
        (props.snapshot && props.snapshot.projects.filter((item) => item.id === p.id).length !== 1)))
  const [lost, setLost] = useState(false)
  useLayoutEffect(() => {
    if (mismatch) setLost(true)
  }, [mismatch])
  if (mismatch || ((panel.threadTask || destination || pin || panel.replyPath) && lost))
    return (
      <section className="files-view">
        <div className="files-notice" role="alert">
          {pin
            ? 'This pinned checkout changed or is unavailable. Reopen Files to select a checkout.'
            : panel.diffLocation
              ? 'This checkout changed. Return to Changes and refresh.'
              : panel.terminalLocation
                ? 'The terminal checkout changed or is unavailable. Select the location again.'
                : fileSource(panel).lost}
          <button className="btn" aria-label="Close project files" onClick={props.close}>
            {pin
              ? 'Close files'
              : panel.diffLocation
                ? 'Back to Changes'
                : panel.terminalLocation
                  ? 'Back to terminal'
                  : fileSource(panel).back}
          </button>
        </div>
      </section>
    )
  if (checkout && address) return <ReplyFiles {...props} checkout={checkout} address={address} />
  return <ProjectFiles key={JSON.stringify([p.id, panel.worker, panel.file])} {...props} initial={initial} />
}

type ReplySource = { branch: string; checkoutId: string; location?: FileLocation }

function ReplyFiles({
  checkout,
  address,
  ...props
}: DetailProps & {
  checkout: NonNullable<ReturnType<typeof replyCheckout>>
  address: NonNullable<ReturnType<typeof replyPath>>
}) {
  const source = fileSource(props.panel)
  const result = useRead<Listing>(props.act, 'listFiles', checkout.source, 0, address.path)
  const list = result?.value
  const problem =
    list &&
    (list.branch !== checkout.branch || !validCheckoutId(list.checkoutId)
      ? source.stale
      : locationProblem(list, address.address, address.path, address.candidates))
  if (!list || problem)
    return (
      <section className="files-view">
        <Notice
          message={problem || result?.error || 'Checking file in ' + checkout.branch + '…'}
          busy={!result}
          retry={props.close}
          retryLabel={source.back}
        />
      </section>
    )
  return (
    <ProjectFiles
      {...props}
      initial={address.path}
      reply={{
        checkoutId: list.checkoutId,
        branch: list.branch,
        location: address.candidates[0],
      }}
    />
  )
}

function ProjectFiles(props: DetailProps & { initial?: string; reply?: ReplySource }) {
  const { p, panel } = props
  function bind(worker: string) {
    const owners = worker ? p.workers.filter((w) => w.id === worker) : []
    const key = JSON.stringify([p.id, worker, owners[0]?.cwd, p.cwd, p.demo])
    return { worker, key, ambiguous: owners.length > 1 }
  }
  const [selection, choose] = useState(() => {
    const initial = p.workers.filter((w) => w.id === panel.worker)
    return bind(initial.length === 1 && !initial[0].cwd ? '' : panel.worker || '')
  })
  const { worker } = selection
  const current = bind(worker)
  const [lost, setLost] = useState(false)
  const pinned = props.filesDocked || !!props.returnToFilesDock
  const changed = pinned && (selection.key !== current.key || current.ambiguous)
  useLayoutEffect(() => {
    if (changed) setLost(true)
    // A regular modal can already have followed a checkout change before
    // the user explicitly docks the current view.
    else if (!pinned && current.key !== selection.key) choose(current)
  }, [changed, pinned, current.key, selection.key])
  // Do not issue a new listing for a replacement checkout while the user
  // is working in a different pane. Reopening requires an explicit choice.
  if (changed || lost)
    return (
      <section className="files-view">
        <div className="files-notice" role="alert">
          This checkout changed or is unavailable. Reopen Files to choose a checkout.
          <button className="btn" aria-label="Close project files" onClick={props.close}>
            Close files
          </button>
        </div>
      </section>
    )
  return <Checkout {...props} key={current.key} worker={worker} choose={(id) => choose(bind(id))} />
}

function Checkout({
  p,
  snapshot,
  panel,
  open,
  close,
  act,
  initial,
  reply,
  foreground,
  dockFiles,
  filesDocked,
  returnToFilesDock,
  worker,
  choose,
}: DetailProps & {
  initial?: string
  reply?: ReplySource
  worker: string
  choose: (id: string) => void
}) {
  const [revision, setRevision] = useState(0)
  const [filter, setFilter] = useState('')
  const request = useRef(initial)
  const [selection, setSelection] = useState<{
    path: string
    checkoutId: string
    revision: number
    location?: FileLocation | LinePin
    prior?: Reading
  }>()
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
  const thread = panel.threadTask
  const pinned = filesDocked || !!returnToFilesDock
  const destination = panel.diffLocation || panel.terminalLocation || reply
  const locked = !!thread || !!destination || !!panel.filePin
  const selected = p.workers.find((w) => w.id === worker)
  const expectedBranch = selected?.cwd ? selected.branch : p.branch
  // The task editor can be waiting on a successful read when this checkout
  // changes or the original Files panel loses its locked source.
  const lifetime = useRef<AbortController>(null)
  useLayoutEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => controller.abort()
  }, [expectedBranch])
  const agents = p.workers.filter(
    (w) => !w.archived && !noCheckout(w) && (w.cwd || p.cwd) === (selected?.cwd || p.cwd),
  )
  // For a shared checkout without an explicit owner, the task form chooses a
  // shared agent. Keep the draft key stable when it creates the first one.
  const assignee =
    agents.find((w) => w.id === (worker || panel.worker)) || (worker && !thread ? agents[0] : undefined)
  const archived = thread ? !assignee : !!worker && (!selected || !assignee)
  function clearPreview() {
    setSelection(undefined)
    setHit(undefined)
    setShowFile(false)
  }
  function refresh() {
    setDiscovered([])
    // After a checkout mismatch, Refresh only renews the listing. Require
    // a new choice even if the original checkout has since returned.
    if (stale || (!showFile && (view.current?.clientWidth ?? 0) <= 740)) clearPreview()
    setReviewing(false)
    setPending(undefined)
    setHit(undefined)
    setRevision((n) => n + 1)
  }
  const unavailable = !!worker && !selected?.cwd
  // A late failure from an earlier request cannot expire a refreshed list.
  const [expired, setExpired] = useState(-1)
  const expire = () => setExpired((n) => Math.max(n, revision))
  // The source panel already verified the checkout. Bind even the first
  // file listing and every refresh to that identity.
  const result = useRead<Listing>(
    destination ? checkedRead(act, destination.checkoutId, expire) : act,
    'listFiles',
    worker,
    revision,
    unavailable ? undefined : '',
  )
  const [origin, setOrigin] = useState<string | undefined>(destination?.checkoutId)
  const expected = destination?.branch || panel.filePin?.branch || (thread && !p.demo && expectedBranch)
  const replaced = !!(
    result?.value &&
    ((origin && origin !== result.value.checkoutId) || (expected && expected !== result.value.branch))
  )
  const stale =
    replaced || expired === revision || (!!result?.value && !validCheckoutId(result.value.checkoutId))
  const list = stale ? undefined : result?.value
  const readHere = checkedRead(act, list?.checkoutId, expire)
  const previousCheckout = useRef<string>(undefined)
  useLayoutEffect(() => {
    if (!list) return
    if ((thread || panel.filePin) && !origin) setOrigin(list.checkoutId)
    // A refresh can discover a different checkout at the identical path.
    if (previousCheckout.current && previousCheckout.current !== list.checkoutId) {
      clearPreview()
      setExcerpts([])
    }
    previousCheckout.current = list.checkoutId
    if (relativeFile(request.current)) {
      setSelection({
        path: request.current,
        checkoutId: list.checkoutId,
        revision,
        location: destination?.location || panel.filePin?.lines,
      })
      request.current = undefined
      setShowFile(true)
    }
  }, [list, revision, thread, destination, origin, panel.filePin])
  const query = filter.trim()
  const remote = !searching && !reviewing && list?.truncated && query ? query : undefined
  const matches = useRead<Listing>(readHere, 'listFiles', worker, revision, remote, 160)
  const branch = list?.branch

  const ambiguous =
    (worker && p.workers.filter((w) => w.id === worker).length !== 1) ||
    (snapshot && snapshot.projects.filter((item) => item.id === p.id).length !== 1)
  const shortcuts = useFileShortcuts(p, worker, ambiguous ? undefined : list)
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
  const source = read?.value?.path === path ? read?.value : undefined
  const location = selection?.revision === revision ? selection.location : undefined
  const pinnedLines = location && 'hash' in location ? location : undefined
  const verification = useVerifiedLines(source, pinnedLines)
  // Validate the bytes returned to the viewer, not only the earlier patch.
  // A later manual Files navigation has its own location and validation.
  const lineChanged = useMemo(
    () =>
      !!(
        source &&
        location &&
        location === panel.diffLocation?.location &&
        !panel.diffLocation.matches?.(source)
      ),
    [source, location, panel.diffLocation],
  )
  const preview = lineChanged ? undefined : source
  const tabs = useFileTabs(
    ambiguous || stale
      ? null
      : list && JSON.stringify([p.id, !!p.demo, worker, list.branch, list.checkoutId]),
    preview,
  )
  // A late preview must not move the cursor after the user leaves the filter.
  const browsing = foreground !== false && !searching && !reviewing
  useLayoutEffect(() => {
    if (location && !read && (!browsing || !showFile)) clearPreview()
  }, [location, read, browsing, showFile])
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
  function draft(
    items: CapturedExcerpt[],
    proposal?: { edit: Edit; hash: string },
    recipient = assignee?.id,
  ) {
    if (!list || ((pinned || thread) && foreground === false) || (thread && assignee?.id !== panel.worker))
      return
    const { paths, context } = combine(items)
    const file = paths.join(', ')
    const reviewDraft = proposal
      ? assignment(proposal.edit, thread?.goal)
      : thread && { title: thread.goal, key: thread.key, context: '', files: file, expected: '' }
    const fileEvidence: FileEvidence = {
      project: p.id,
      [checkoutLifetime]: lifetime.current?.signal,
      checkoutId: list.checkoutId,
      worker,
      cwd: p.demo ? '' : selected?.cwd || p.cwd || '',
      ranges: items.map(({ range }) => ({ ...range })),
      ...(proposal && { editHash: proposal.hash }),
    }
    open({
      kind: 'task',
      worker: recipient,
      file,
      ...(reviewDraft && { reviewDraft }),
      evidenceKind: 'files',
      contextDraft: proposal ? editReference(proposal.edit) : context,
      fileEvidence,
    })
  }
  // A preview can stay open while another worker edits or removes the file.
  // Validate again at handoff, without replacing a user's selection silently.
  const checkedPath = pending?.excerpt.source.path
  const changed = pending && failed === pending
  const checking = !!pending && !changed
  const handoff = useDockedHandoff(view, checking && !pending?.add)
  const drop =
    filesDocked && !ambiguous && !locked && !archived && foreground !== false
      ? { project: p, cwd: selected?.cwd || p.cwd }
      : undefined
  const [dropChanged, setDropChanged] = useState(false)
  const lostTarget = pending?.target && (!drop || !currentDrop(drop, pending.target))
  useLayoutEffect(() => {
    if (lostTarget) {
      setDropChanged(true)
      setPending(undefined)
    } else if (pending) setDropChanged(false)
  }, [lostTarget, pending])
  const capture = useEffectEvent(async ({ excerpt, add }: Selection, active: () => boolean) => {
    // Leave the checked read until last, even if computing the digest stalls.
    const range = await captureRange(excerpt)
    if (!active()) return
    // Review verifies every file before revealing the preview. Avoid reading
    // the same file twice in succession for the direct Review excerpt path.
    if (thread && !add) return { ...excerpt, range }
    const current = await readHere('readFile', { worker, path: excerpt.source.path })
    if (unchanged(excerpt.source, current)) return { ...excerpt, range }
  })
  const accept = useEffectEvent((choice: Selection, item?: CapturedExcerpt) => {
    if (!list || pending !== choice) return
    if (choice.target && (!drop || !currentDrop(drop, choice.target))) {
      setDropChanged(true)
      setPending(undefined)
      return
    }
    if (!item) return setFailed(choice)
    setPending(undefined)
    if (archived) return
    if (choice.add) setExcerpts((items) => [...items, item])
    else if (thread) {
      setExcerpts([item])
      setReviewing(true)
    } else if (handoff.current) draft([item], undefined, choice.target?.id)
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
  function select(path: string, match?: SearchHit, location?: FileLocation | LinePin, prior?: Reading) {
    if (!list) return
    // A narrow pane hides the navigator when showing a file. Keep a
    // keyboard target in this pane until its preview arrives.
    if (filesDocked && view.current && view.current.clientWidth <= 740)
      view.current.focus({ preventScroll: true })
    leaveFile()
    // Recheck permissions and line contents even for a match in the open file.
    setReadVersion((n) => n + 1)
    setHit(match)
    setSelection({ path, checkoutId: list.checkoutId, revision, location, prior })
    setShowFile(true)
  }
  function openTab(name: string, prior?: Reading) {
    if (foreground === false || reviewing || ambiguous || (name === path && preview && showFile)) return
    select(name, undefined, undefined, prior)
  }
  function closeTab(name: string) {
    tabs.remove(name)
    if (name === path) {
      leaveFile()
      clearPreview()
    }
  }
  function openSearch() {
    if (filesDocked) view.current?.focus({ preventScroll: true })
    setPending((choice) => (choice?.add ? choice : undefined))
    setReviewing(false)
    setSearching(true)
    setShowFile(false)
    requestAnimationFrame(() => selectField(searchField.current))
  }

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.key.toLowerCase() !== 'f') return
      if (
        event.altKey ||
        event.defaultPrevented ||
        event.isComposing ||
        !view.current?.getClientRects().length ||
        !filesTarget(view.current, event.target)
      )
        return
      event.preventDefault()
      openSearch()
    }
    if (foreground === false) return
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [foreground, filesDocked])

  return (
    <section
      className="files-view"
      ref={view}
      data-files-docked={!!filesDocked}
      tabIndex={filesDocked ? -1 : undefined}
    >
      <div className="files-head">
        <span className="files-icon">
          <FolderOpen size={19} />
        </span>
        <div className="files-heading">
          <h2 title={reply ? fileSource(panel).title : undefined}>
            {reply ? 'Current checkout' : 'Project files'}
          </h2>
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
          disabled={locked}
          title={unavailable ? undefined : selected?.cwd || p.cwd}
          value={worker}
          onChange={locked ? undefined : (e) => choose(e.target.value)}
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
        {list && !reviewing && (tabs.tabs.length > 0 || tabs.closed.length > 0) && (
          <FileTabMenu
            tabs={tabs.tabs}
            closed={tabs.closed}
            current={path}
            open={openTab}
            close={closeTab}
            foreground={foreground}
          />
        )}
        <button
          className="icon-btn"
          title="Refresh files"
          aria-label="Refresh files"
          onClick={refresh}
          disabled={busy || unavailable || replaced || (!!destination && stale)}
        >
          <RefreshCw size={16} className={busy ? 'files-busy' : ''} />
        </button>
        {dockFiles && (
          <button
            type="button"
            className="icon-btn files-dock-toggle"
            title={pinned ? 'Undock files' : 'Dock files'}
            aria-label={pinned ? 'Undock files' : 'Dock files'}
            onClick={dockFiles}
          >
            {pinned ? <PanelsTopLeft size={16} /> : <LayoutPanelLeft size={16} />}
          </button>
        )}
        <button
          className="icon-btn"
          title={returnToFilesDock ? 'Close and keep files pinned' : 'Close'}
          aria-label="Close project files"
          onClick={returnToFilesDock || close}
        >
          <X size={18} />
        </button>
      </div>
      {thread && assignee && (
        <div className="files-thread-task">
          <strong title={assignee.name + ' · ' + assignee.id}>
            Separate task for {assignee.name}
            {branch && <span className="files-thread-branch"> · {branch}</span>}
          </strong>
          <span>Your draft stays in chat. This won’t steer the agent.</span>
        </div>
      )}
      {list && !reviewing && (
        <FileTabs
          tabs={tabs.tabs}
          current={path}
          open={openTab}
          close={closeTab}
          fallback={() => {
            const host = view.current
            if (!host) return
            const items = host.querySelectorAll<HTMLElement>(
              '.files-code button[tabindex="0"], .files-find input, .files-nav input, .files-head button',
            )
            const focus = Array.from(items).filter(
              (b) => b.getClientRects().length && !b.matches(':disabled'),
            )
            const next = focus.find((b) => !b.closest('.files-head')) || focus[0]
            next?.focus({ preventScroll: true })
          }}
        />
      )}
      {list && (shortcuts.pins.temporary || shortcuts.recent.temporary || shortcuts.lines.temporary) && (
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
      {dropChanged && list && (
        <div className="files-warning" role="status">
          <span>The agent or checkout changed. Choose an agent again.</span>
          <button className="icon-btn" aria-label="Dismiss warning" onClick={() => setDropChanged(false)}>
            <X size={14} />
          </button>
        </div>
      )}
      {list && excerpts.length > 0 && (
        <ExcerptBar
          excerpts={excerpts}
          reviewing={reviewing}
          canSwitch={!locked && p.workers.some((w) => w.cwd)}
          busy={checking}
          toggle={() => setReviewing(!reviewing)}
        />
      )}
      {list && reviewing && (
        <ExcerptReview
          goal={thread?.goal}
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
      ) : panel.filePin && stale ? (
        <Notice
          message="This pinned checkout changed or is unavailable. Reopen Files to select a checkout."
          retry={close}
          retryLabel="Close files"
        />
      ) : destination && stale ? (
        <Notice
          message={
            panel.diffLocation
              ? 'The checkout changed. Return to Changes and refresh.'
              : reply
                ? fileSource(panel).stale
                : 'The terminal checkout changed. Select the location again.'
          }
          retry={close}
          retryLabel={
            panel.diffLocation ? 'Back to Changes' : reply ? fileSource(panel).back : 'Back to terminal'
          }
        />
      ) : replaced ? (
        <Notice
          message="This thread’s checkout changed. Reopen Files from the thread."
          retry={close}
          retryLabel="Back to thread"
        />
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
                <QuickFiles
                  shortcuts={shortcuts}
                  available={available}
                  select={(path, pin) => select(path, undefined, pin)}
                  path={path}
                />
              }
              files={filtered?.files}
              total={filtered?.total}
              truncated={filtered?.truncated}
              error={matches?.error}
              filter={filter}
              setFilter={(value) => {
                if (location && !read) clearPreview()
                setFilter(value)
              }}
              path={path}
              version={readVersion}
              lookup={
                browsing
                  ? async (query) => {
                      const found: Listing = await readHere('listFiles', { worker, query })
                      if (found.checkoutId !== list.checkoutId) throw new Error(checkoutChanged)
                      return found
                    }
                  : undefined
              }
              select={(path, target) => select(path, undefined, target)}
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
                    if (filesDocked) view.current?.focus({ preventScroll: true })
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
              {verification === 'changed' && (
                <div className="files-warning" role="status">
                  The file changed or the pin could not be verified. Select the lines again.
                </div>
              )}
              {verification === 'checking' ? (
                <Notice message="Checking pinned lines…" busy />
              ) : lineChanged ? (
                <Notice
                  message="This line changed or is outside the loaded preview. Return to Changes and refresh."
                  retry={close}
                  retryLabel="Back to Changes"
                />
              ) : !preview ? (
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
                  reading={tabs.reading}
                  priorEdit={tabs.edit}
                  prior={selection?.revision === revision ? selection.prior : undefined}
                  shortcuts={shortcuts}
                  reviewFirst={!!thread}
                  foreground={foreground !== false && !reviewing}
                  excerpts={excerpts}
                  hit={hit}
                  location={browsing && showFile && verification !== 'changed' ? location : undefined}
                  archived={archived}
                  checking={checking}
                  draft={setPending}
                  drop={drop}
                  tools={{
                    goal: thread?.goal,
                    unavailable: !!ambiguous || archived,
                    read: async () => {
                      const signal = lifetime.current?.signal
                      const current = await readHere('readFile', { worker, path })
                      if (!signal || signal.aborted) throw new Error(checkoutChanged)
                      return current
                    },
                    draft: (item, proposal) => draft([item], proposal),
                  }}
                />
              )}
            </section>
          )}
        </div>
      )}
    </section>
  )
}
