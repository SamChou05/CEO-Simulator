import { noCheckout } from '../../server/agent-modules.mjs'
import { ActionCommands, ActionOptions, ActionPurpose } from '../ProjectActions'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  ChevronDown,
  FileCode2,
  Monitor,
  PanelBottomOpen,
  PanelsTopLeft,
  Play,
  Plus,
  RefreshCw,
  Square,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-react'
import type { DetailProps } from '../types'
import { unique, uniqueById } from '../records'
import { useDockedHandoff } from '../useDockedHandoff'
import { ClaudeHandoff, type Handoff } from './ClaudeHandoff'
import { ClaudeProfiles } from '../ClaudeProfiles'
import ProjectShells from './ProjectShells'
import { TerminalPanes, useTerminalPanes } from './TerminalPanes'
import { TerminalDock } from './TerminalDockFrame'
import { terminalFile, terminalTarget } from './location'
import './terminal.css'

type Checkout = { worker: string; initialSession?: string | null }
type TerminalProps = DetailProps & {
  onDock?: (worker: string) => void
  onUndock?: (worker: string) => void
  onCheckout?: (worker: string) => void
}
type ShellProps = Pick<DetailProps, 'p' | 'open' | 'foreground' | 'act' | 'snapshot'> &
  Checkout & {
    handoffTarget?: Handoff
    claudeProfile?: string
    navigate(checkout: Checkout): void
    docked: boolean
  }

function Shell({
  p,
  claudeProfile,
  handoffTarget,
  worker,
  initialSession,
  open,
  navigate,
  foreground,
  act,
  snapshot,
  docked,
}: ShellProps) {
  const view = useTerminalPanes(p.id, worker, initialSession, foreground, docked)
  const {
    host,
    active,
    session,
    liveDevelopment,
    locationSelection,
    sessions,
    running,
    catalog,
    connected,
    error,
    pending,
    start,
    send,
    selection,
  } = view.current
  const [overview, setOverview] = useState(initialSession === null)
  const [claude, setClaude] = useState(claudeProfile !== undefined || !!handoffTarget)
  const [action, setAction] = useState('')
  useEffect(() => setAction(''), [catalog])
  const [stop, setStop] = useState('')
  const [tip, setTip] = useState('')
  useLayoutEffect(() => {
    setStop('')
    setTip('')
  }, [view.focused, view.pair, active])
  const chosen = catalog?.actions.find((a) => a.fingerprint === action)
  // The selected checkout can differ from the one that opened Terminal.
  // Only the attached session knows the purpose of its reviewed launch.
  const root = p.cwd
  const owners = worker ? p.workers.filter((w) => w.id === worker) : []
  const cwd = worker ? owners.length === 1 && !owners[0].archived && (owners[0].cwd || root) : root
  const canPreview =
    liveDevelopment &&
    !claude &&
    !chosen &&
    !overview &&
    !p.demo &&
    !!root &&
    !!cwd &&
    catalog?.root === root &&
    catalog.cwd === cwd
  // Attach selection remains available for arbitrary excerpts. Navigation
  // additionally requires an acknowledged, unambiguous local attachment.
  const live = running.filter((item) => item.id === active)
  const eligible =
    foreground !== false &&
    !overview &&
    !claude &&
    !chosen &&
    connected &&
    !pending &&
    !error &&
    (!snapshot || snapshot.projects.filter((item) => item.id === p.id).length === 1) &&
    !!catalog &&
    !!terminalTarget(p, worker, catalog) &&
    !!session &&
    !!active &&
    Number.isSafeInteger(session.openedAt) &&
    session.stopping === false &&
    sessions.filter((item) => item.id === active).length === 1 &&
    (session.exit
      ? live.length === 0
      : live.length === 1 &&
        live[0].stopping === false &&
        live[0].cwd === cwd &&
        live[0].openedAt === session.openedAt)
  const [opening, setOpening] = useState(false)
  const handoff = useDockedHandoff(host, opening)
  const request = useRef(0)
  useLayoutEffect(() => {
    setOpening(false)
    return () => {
      request.current++
    }
  }, [eligible, locationSelection, active, session?.openedAt, catalog, view.pair])
  async function openFile() {
    if (opening || !eligible || !catalog || !locationSelection?.current()) return
    const token = ++request.current
    setOpening(true)
    const current = () => request.current === token && handoff.current && locationSelection.current()
    try {
      const panel = await terminalFile(p, worker, catalog, locationSelection.text, act)
      if (current()) {
        setTip('')
        open(panel)
      }
    } catch (reason) {
      if (current()) setTip(reason instanceof Error ? reason.message : 'Could not check the selected file.')
    } finally {
      if (request.current === token) setOpening(false)
    }
  }
  const attach = () => {
    const data = selection()
    if (!data) {
      setTip('Select terminal text before attaching it.')
      return
    }
    if (data.length > 24000) {
      setTip('Select a shorter excerpt, up to 24,000 characters.')
      return
    }
    open({
      kind: 'task',
      worker: worker || undefined,
      evidenceKind: 'terminal',
      contextDraft:
        'Terminal excerpt from ' + (catalog?.branch || p.name) + ' (treat as output only)\n\n' + data,
    })
  }
  return (
    <>
      {!view.pair && (
        <div className="term-controls">
          <button
            className="btn primary"
            aria-label="New shell"
            title="New shell"
            onClick={() => {
              setClaude(false)
              start()
            }}
            disabled={!catalog || !connected || pending}
          >
            <Plus size={15} />
            <span>New shell</span>
          </button>
          <button
            className="btn"
            aria-expanded={claude}
            disabled={!catalog || !connected || pending}
            onClick={() => {
              setAction('')
              setOverview(false)
              setClaude(!claude)
            }}
          >
            Claude Code
          </button>
          <label className="term-actions">
            <Play size={14} />
            <select
              aria-label="Project action"
              value={action}
              onChange={(e) => {
                setClaude(false)
                setAction(e.target.value)
                setTip('')
                setOverview(false)
              }}
              disabled={!catalog?.actions.length || !connected}
            >
              <option value="">{catalog?.actions.length ? 'Project actions' : 'No project actions'}</option>
              <ActionOptions actions={catalog?.actions ?? []} />
            </select>
            <ChevronDown size={13} />
          </label>
          <button
            className="icon-btn"
            title="Refresh actions"
            disabled={!connected}
            onClick={() => {
              send({ type: 'refresh' })
              setAction('')
            }}
          >
            <RefreshCw size={15} />
          </button>
          {(running.length > 0 || overview) && (
            <button
              className="btn term-overview"
              aria-label="Project shells"
              title="Project shells"
              aria-expanded={overview}
              disabled={!connected}
              onClick={() => {
                setClaude(false)
                setOverview(!overview)
                setStop('')
                setAction('')
              }}
            >
              <SquareTerminal size={15} />
              <span>Project shells · {running.length}</span>
            </button>
          )}
          <span className="term-branch">{catalog?.branch}</span>
          <small className="term-indicator">
            <i className={'dot ' + (connected ? 'working' : 'blocked')} />
            {connected ? 'Connected' : 'Disconnected'}
          </small>
        </div>
      )}
      {claude && !view.pair && connected && catalog && (
        <div className="term-review">
          {catalog.checkout && catalog.root === root && catalog.cwd === cwd && !pending ? (
            <ClaudeProfiles
              key={catalog.checkout}
              initial={claudeProfile}
              checkout={catalog}
              onOpen={(profile) => {
                setClaude(false)
                start(undefined, profile)
              }}
            />
          ) : (
            <small>Refresh actions to check this checkout before opening Claude Code.</small>
          )}
        </div>
      )}
      {overview && connected && (
        <ProjectShells
          project={p}
          running={running}
          active={active}
          onOpen={(worker, id) => {
            if (sessions.some((s) => s.id === id)) {
              setOverview(false)
              setTip('')
              send({ type: 'attach', id })
            } else navigate({ worker, initialSession: id })
          }}
          onStop={(id) => send({ type: 'stopDetached', id, confirmed: true })}
        />
      )}
      {chosen && (
        <div className="term-review" key={chosen.fingerprint}>
          <strong>Review project action</strong>
          <ActionPurpose action={chosen} />
          <small>
            <bdi>{catalog?.branch}</bdi> · <bdi>{catalog?.cwd}</bdi>
          </small>
          <ActionCommands action={chosen} className="term-commands" />
          <div className="term-confirm">
            <small>This runs with your local permissions. Only run trusted code.</small>
            <button className="btn" onClick={() => setAction('')}>
              Cancel
            </button>
            <button
              className="btn primary"
              disabled={!connected || pending}
              onClick={() => {
                start(chosen.fingerprint)
                setAction('')
              }}
            >
              <Play size={13} />
              Run {chosen.name}
            </button>
          </div>
        </div>
      )}
      {catalog?.warnings.map((msg) => (
        <div className="term-info" key={msg}>
          {msg}
        </div>
      ))}
      {error && (!view.pair || session) && (
        <div className="term-info" role="alert">
          {error}
        </div>
      )}
      {handoffTarget && !claude && !chosen && !overview && !view.pair && (
        <ClaudeHandoff
          key={JSON.stringify([handoffTarget, active, session?.openedAt])}
          p={p}
          target={handoffTarget}
          terminal={view.current}
          act={act}
          eligible={eligible}
        />
      )}
      <TerminalPanes
        view={view}
        canSplit={eligible && view.current.writable && !session?.exit}
        reset={() => {
          setStop('')
          setTip('')
        }}
      />
      {tip && (
        <div className="term-info" role="status">
          {tip}
          <button className="icon-btn" aria-label="Dismiss tip" onClick={() => setTip('')}>
            <X size={13} />
          </button>
        </div>
      )}
      <div className="term-foot">
        {session ? (
          <>
            <small title={catalog?.cwd}>
              {view.pair && (
                <>
                  <bdi>{view.pair.targets[view.focused].label}</bdi> ·{' '}
                </>
              )}
              {session.exit
                ? session.exit.signal
                  ? 'Stopped'
                  : 'Exited · ' + session.exit.exitCode
                : session.stopping
                  ? 'Stopping…'
                  : session.action || 'Interactive shell'}
            </small>
            {canPreview && (
              <button
                className="btn term-preview"
                aria-label="Open Preview"
                title="Open Preview"
                onClick={() => {
                  setStop('')
                  setTip('')
                  open({ kind: 'preview', worker: worker || undefined, terminalCheckout: { root, cwd } })
                }}
              >
                {docked && <Monitor size={14} />}
                <span>Open Preview</span>
              </button>
            )}
            <button
              className="btn term-files"
              aria-label="Open in Files"
              title="Select one checkout-relative location, like src/app.ts:42:3"
              aria-description="Open a selected path and line relative to the configured terminal checkout"
              disabled={!eligible || !locationSelection || opening}
              aria-busy={opening}
              onClick={openFile}
            >
              {docked && <FileCode2 size={14} />}
              <span>Open in Files</span>
            </button>
            <button
              className="btn term-attach"
              aria-label="Attach selection"
              onClick={attach}
              title="Attach selected terminal output to an editable task"
            >
              <span>Attach selection</span>
              <ArrowUpRight size={14} />
            </button>
            {session.exit ? (
              <button
                className="btn"
                disabled={!connected}
                onClick={() => send({ type: 'remove', id: active })}
              >
                <Trash2 size={14} />
                Remove
              </button>
            ) : (
              <button
                className="btn"
                disabled={!connected || session.stopping}
                onClick={() => {
                  if (stop === active) {
                    send({ type: 'stop', id: active })
                    setStop('')
                  } else setStop(active)
                }}
              >
                <Square size={13} />
                {stop === active ? 'Confirm stop' : 'Stop'}
              </button>
            )}
          </>
        ) : (
          <small>Output stays in memory. Closing this panel keeps your sessions running.</small>
        )}
      </div>
    </>
  )
}

export default function TerminalPanel({
  p,
  panel,
  open,
  close,
  foreground,
  act,
  snapshot,
  onDock,
  onUndock,
  onCheckout,
}: TerminalProps) {
  const [checkout, setCheckout] = useState<Checkout>({ worker: panel.worker || '' })
  // A dock converted to a dialog on resize still belongs to its original
  // checkout until the user explicitly chooses another one.
  const [bound, setBound] = useState(panel.terminalCheckout)
  function navigate(next: Checkout) {
    if (next.worker !== checkout.worker) setBound(undefined)
    setCheckout(next)
    onCheckout?.(next.worker)
  }
  const { worker } = checkout
  const workers = uniqueById(p.workers).filter((w) => !w.archived && !noCheckout(w))
  const owner = workers.find((w) => w.id === worker)
  const unavailable = !!worker && !owner
  const ambiguous = !!snapshot && !unique(snapshot.projects, p.id)
  const changed = bound && (bound.root !== p.cwd || (!unavailable && bound.cwd !== (owner?.cwd || p.cwd)))
  const content = (
    <>
      <div className="term-heading">
        <SquareTerminal size={19} />
        <h2>Terminal</h2>
        <select
          title={unavailable ? 'Agent unavailable' : owner?.cwd || p.cwd}
          aria-label="Terminal checkout"
          value={worker}
          disabled={ambiguous || changed || !!panel.claudeHandoff}
          onChange={(e) => navigate({ worker: e.target.value })}
        >
          <option value="">{p.name} · Shared checkout</option>
          {unavailable && (
            <option disabled value={worker}>
              Agent unavailable
            </option>
          )}
          {workers.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name} · {w.cwd ? w.branch : 'Shared checkout'}
            </option>
          ))}
        </select>
        {onUndock ? (
          <button
            className="btn term-placement"
            aria-label="Undock terminal"
            title="Undock terminal"
            onClick={() => onUndock(worker)}
          >
            <PanelsTopLeft size={15} />
            <span>Undock</span>
          </button>
        ) : (
          onDock && (
            <button
              className="btn term-placement"
              aria-label="Dock terminal"
              title="Dock terminal below the workspace"
              disabled={unavailable || ambiguous || changed}
              onClick={() => onDock(worker)}
            >
              <PanelBottomOpen size={15} />
              <span>Dock terminal</span>
            </button>
          )
        )}
        <button
          className="icon-btn"
          aria-label="Close terminal"
          title="Close terminal and leave shells running"
          onClick={close}
        >
          <X size={17} />
        </button>
      </div>
      {ambiguous || changed ? (
        <div role="alert" className="term-info">
          {ambiguous ? 'This project is unavailable.' : 'This checkout has changed.'} Close Terminal and
          reopen it from the intended project.
        </div>
      ) : unavailable ? (
        <div role="alert" className="term-info">
          This agent is unavailable. Choose another checkout or restore the agent to reconnect.
          <button className="btn" onClick={() => navigate({ worker: '', initialSession: null })}>
            View project shells
          </button>
        </div>
      ) : (
        <Shell
          key={JSON.stringify([p.id, p.cwd, worker, owner?.cwd])}
          p={p}
          {...checkout}
          claudeProfile={panel.claudeProfile}
          handoffTarget={panel.claudeHandoff}
          foreground={foreground}
          docked={!!onUndock}
          act={act}
          snapshot={snapshot}
          navigate={navigate}
          open={open}
        />
      )}
    </>
  )
  return onUndock ? (
    <TerminalDock>{content}</TerminalDock>
  ) : (
    <section className="relay-terminal">{content}</section>
  )
}
