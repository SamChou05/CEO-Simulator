import { useEffect, useState } from 'react'
import {
  ArrowUpRight,
  ChevronDown,
  Check,
  Play,
  Plus,
  RefreshCw,
  Square,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-react'
import type { DetailProps } from '../types'
import ProjectShells from './ProjectShells'
import { useTerminal } from './useTerminal'
import './terminal.css'

type Checkout = { worker: string; initialSession?: string | null }
type ShellProps = Pick<DetailProps, 'p' | 'open'> & Checkout & { navigate(checkout: Checkout): void }

function Shell({ p, worker, initialSession, open, navigate }: ShellProps) {
  const { host, active, sessions, running, catalog, connected, error, pending, start, send, selection } =
    useTerminal(p.id, worker, initialSession)
  const [overview, setOverview] = useState(initialSession === null)
  const [action, setAction] = useState('')
  useEffect(() => setAction(''), [catalog])
  const [stop, setStop] = useState('')
  const [tip, setTip] = useState('')
  const session = sessions.find((s) => s.id === active)
  const chosen = catalog?.actions.find((a) => a.fingerprint === action)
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
      <div className="term-controls">
        <button className="btn primary" onClick={() => start()} disabled={!catalog || !connected || pending}>
          <Plus size={15} />
          New shell
        </button>
        <label className="term-actions">
          <Play size={14} />
          <select
            aria-label="Project action"
            value={action}
            onChange={(e) => {
              setAction(e.target.value)
              setTip('')
              setOverview(false)
            }}
            disabled={!catalog?.actions.length || !connected}
          >
            <option value="">{catalog?.actions.length ? 'Project actions' : 'No project actions'}</option>
            {catalog?.actions.map((a) => (
              <option value={a.fingerprint} key={a.fingerprint}>
                {a.name} · {a.source}
              </option>
            ))}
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
            className="btn"
            aria-label="Project shells"
            aria-expanded={overview}
            disabled={!connected}
            onClick={() => {
              setOverview(!overview)
              setStop('')
              setAction('')
            }}
          >
            <SquareTerminal size={15} />
            Project shells · {running.length}
          </button>
        )}
        <span className="term-branch">{catalog?.branch}</span>
        <small className="term-indicator">
          <i className={'dot ' + (connected ? 'working' : 'blocked')} />
          {connected ? 'Connected' : 'Disconnected'}
        </small>
      </div>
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
        <div className="term-review">
          <strong>Review project action</strong>
          <small>
            {chosen.source} · {catalog?.cwd}
          </small>
          {chosen.steps.map((step) => (
            <code key={step.name}>
              {step.name} → {step.command}
            </code>
          ))}
          <div>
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
      {error && (
        <div className="term-info" role="alert">
          {error}
        </div>
      )}
      <div className="term-tabs">
        {sessions.map((s, i) => (
          <button
            key={s.id}
            aria-pressed={active === s.id}
            onClick={() => {
              setStop('')
              setTip('')
              send({ type: 'attach', id: s.id })
            }}
          >
            {s.exit?.exitCode === 0 && !s.exit.signal ? (
              <Check size={13} />
            ) : (
              <i className={'dot ' + (s.exit ? 'failed' : 'working')} />
            )}
            {s.title}
            {!s.action ? ' ' + (i + 1) : ''}
          </button>
        ))}
      </div>
      <div className="term-screen">
        <div className="term-host" ref={host} onKeyDown={(e) => e.stopPropagation()} />
        {!session && (
          <div className="term-empty">
            <SquareTerminal size={27} />
            <strong>
              {!connected
                ? 'Waiting for the local server'
                : sessions.length
                  ? 'Select a terminal tab to reconnect'
                  : 'Start a terminal in this checkout'}
            </strong>
            <span>{catalog?.cwd}</span>
            {connected && (
              <small>
                Choose New shell or review an action from relay.json or package.json. Shells use your local
                account and stay running while Relay’s server is open.
              </small>
            )}
          </div>
        )}
      </div>
      {tip && (
        <div className="term-info">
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
              {session.exit
                ? session.exit.signal
                  ? 'Stopped'
                  : 'Exited · ' + session.exit.exitCode
                : session.stopping
                  ? 'Stopping…'
                  : session.action || 'Interactive shell'}
            </small>
            <button
              className="btn"
              onClick={attach}
              title="Attach selected terminal output to an editable task"
            >
              Attach selection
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

export default function TerminalPanel({ p, panel, open, close }: DetailProps) {
  const [checkout, navigate] = useState<Checkout>({ worker: panel.worker || '' })
  const { worker } = checkout
  const owner = p.workers.find((w) => w.id === worker && !w.archived)
  const unavailable = !!worker && !owner
  return (
    <section className="relay-terminal">
      <div className="term-heading">
        <SquareTerminal size={19} />
        <h2>Terminal</h2>
        <select
          title={unavailable ? 'Agent unavailable' : owner?.cwd || p.cwd}
          aria-label="Terminal checkout"
          value={worker}
          onChange={(e) => navigate({ worker: e.target.value })}
        >
          <option value="">{p.name} · Shared checkout</option>
          {unavailable && (
            <option disabled value={worker}>
              Agent unavailable
            </option>
          )}
          {p.workers
            .filter((w) => !w.archived)
            .map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} · {w.cwd ? w.branch : 'Shared checkout'}
              </option>
            ))}
        </select>
        <button className="icon-btn" aria-label="Close terminal" onClick={close}>
          <X size={17} />
        </button>
      </div>
      {unavailable ? (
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
          navigate={navigate}
          open={open}
        />
      )}
    </section>
  )
}
