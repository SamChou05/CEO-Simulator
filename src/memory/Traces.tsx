import { Activity, ChevronRight, RefreshCw, X } from 'lucide-react'
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { deskRequest } from '../desks/data'
import { protectWork } from '../protectWork'
import { retention, verified, type Change, type Run, type Snapshot } from './traceModel'
import './memory.css'
import './traces.css'
import WorkflowLearning from './WorkflowLearning'

const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
const labels: Record<string, string> = {
  mcp: 'MCP',
  acp: 'ACP',
  linked: 'Linked plan',
  'change.partiallyUndone': 'Change partly undone',
  copilot: 'Copilot',
}
function label(value: string) {
  return Object.hasOwn(labels, value)
    ? labels[value]
    : value.charAt(0).toUpperCase() + value.slice(1).replaceAll('.', ' ')
}
function title(run: Run) {
  return label(run.operation) + ' · ' + label(run.provider)
}
function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{stamp.format(at)}</time>
}

function RunDetails({ run, remove, busy }: { run: Run; remove: () => void; busy: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="trace-run" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <ChevronRight size={16} aria-hidden />
        <span>
          <strong>{title(run)}</strong>
          <Time at={run.startedAt} />
        </span>
        <span className="memory-scope" data-shared={run.status === 'succeeded'}>
          {label(run.status)}
        </span>
      </summary>
      {open && (
        <>
          <dl>
            {Object.entries({
              Run: run.id,
              Model: run.model,
              Tokens: run.tokens?.toLocaleString(),
              Project: run.project,
              Task: run.task,
              Worker: run.worker,
              Parent: run.parent,
            }).map(
              ([name, value]) =>
                value && (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>
                      <bdi>{value}</bdi>
                    </dd>
                  </div>
                ),
            )}
            {run.endedAt !== null && (
              <div>
                <dt>Ended</dt>
                <dd>
                  <Time at={run.endedAt} />
                </dd>
              </div>
            )}
          </dl>
          {run.coverage === 'summary' && (
            <p>Summary only. Individual provider steps aren’t available for this run.</p>
          )}
          {run.coverage === 'events' && !run.events.length && <p>No steps recorded.</p>}
          {!!run.events.length && (
            <ol aria-label="Recorded steps">
              {run.events.map((event, i) => (
                <li key={i}>
                  <Time at={event.at} />
                  <span>
                    {label(event.kind)}
                    {event.tool && ' · ' + label(event.tool)}
                    {event.count !== undefined && ' · Count ' + event.count}
                    {event.revision !== undefined && ' · Revision ' + event.revision}
                    {event.item && (
                      <small>
                        Item <bdi>{event.item}</bdi>
                      </small>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {run.truncated && <p>Only the first {run.events.length} steps were saved.</p>}
          <div className="memory-actions">
            <button className="btn memory-danger" disabled={busy} onClick={remove}>
              Delete trace
            </button>
          </div>
        </>
      )}
    </details>
  )
}

type Props = { space: string; name: string; close: () => void }
export default function Traces({ space, name, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef<AbortController | null>(null)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [loading, setLoading] = useState<'inspect' | Change['action']>()
  const busy = !!loading
  const saving = busy && loading !== 'inspect'
  const [error, setError] = useState('')
  const [review, setReview] = useState<Change>()
  const [learning, showLearning] = useState(false)
  const learn = useRef<HTMLButtonElement>(null)
  const description = useId()
  const refresh = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLElement | null>(null)

  const request = useCallback(
    async (action: Change | { action: 'inspect' }) => {
      if (pending.current) return
      const controller = new AbortController()
      pending.current = controller
      setLoading(action.action)
      setError('')
      const timer = window.setTimeout(() => controller.abort(), 15000)
      try {
        const { result } = await deskRequest('/traces', { space, ...action }, controller.signal)
        if (controller.signal.aborted || !verified(result, space, action)) throw Error()
        setSnapshot(result)
      } catch {
        if (pending.current !== controller) return
        setSnapshot(undefined)
        setError(
          action.action === 'inspect'
            ? 'Couldn’t load run traces. Check your connection to Relay and try again.'
            : 'Change unconfirmed. Refresh to check the latest traces and settings before trying again.',
        )
      } finally {
        window.clearTimeout(timer)
        if (pending.current === controller) {
          pending.current = null
          setLoading(undefined)
          setReview(undefined)
        }
      }
    },
    [space],
  )

  useLayoutEffect(() => {
    const box = dialog.current!
    box.showModal()
    void request({ action: 'inspect' })
    return () => {
      pending.current?.abort()
      pending.current = null
      box.close()
    }
  }, [request])

  useLayoutEffect(() => {
    const guard = protectWork()
    guard(saving)
    return () => guard(false)
  }, [saving])

  useLayoutEffect(() => {
    if (busy) return
    if (review) cancel.current?.focus()
    else if (trigger.current) {
      const target = trigger.current
      trigger.current = null
      if (document.activeElement === document.body || document.activeElement === dialog.current)
        (target.isConnected ? target : refresh.current)?.focus()
    }
  }, [review, busy])

  function confirm(action: Change) {
    trigger.current = document.activeElement as HTMLElement
    setReview(action)
  }
  function back() {
    if (saving) return
    if (review) setReview(undefined)
    else close()
  }
  function settings(enabled: boolean, days: number) {
    if (!snapshot) return
    trigger.current = document.activeElement as HTMLElement
    const change: Change = { action: 'settings', expected: snapshot.revision, enabled, days }
    if (days < snapshot.days) confirm(change)
    else void request(change)
  }
  const selected =
    review?.action === 'forget' ? snapshot?.runs.find((run) => run.id === review.id) : undefined
  return createPortal(
    <dialog
      ref={dialog}
      className="memory-dialog trace-dialog"
      aria-label="Run traces"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault()
        back()
      }}
    >
      <div className="memory-header">
        <span className="memory-icon">
          <Activity size={21} />
        </span>
        <div>
          <h1>Run traces</h1>
          <p>
            <bdi>{name}</bdi> · On this device
          </p>
        </div>
        <button
          className="icon-btn"
          ref={refresh}
          title="Refresh traces"
          aria-label="Refresh traces"
          disabled={busy || !!review}
          onClick={() => {
            trigger.current = refresh.current
            void request({ action: 'inspect' })
          }}
        >
          <RefreshCw size={16} />
        </button>
        <button
          className="icon-btn"
          disabled={saving}
          aria-label={review ? 'Back to traces' : 'Close traces'}
          onClick={back}
        >
          <X size={18} />
        </button>
      </div>
      <div className="memory-body" aria-busy={busy}>
        {error && (
          <div className="memory-error" role="alert">
            {error}
          </div>
        )}
        {!snapshot && busy && <p role="status">Loading run traces…</p>}
        {snapshot && (
          <>
            <div hidden={!!review}>
              <section className="memory-settings" aria-label="Trace settings">
                <label>
                  <input
                    type="checkbox"
                    checked={snapshot.enabled}
                    disabled={busy}
                    aria-label="Record run traces"
                    aria-describedby={description}
                    onChange={(event) => settings(event.target.checked, snapshot.days)}
                  />
                  <span>
                    Record run traces
                    <small id={description}>
                      Save timing, provider, status and available steps for new runs in this workspace. Traces
                      exclude prompts, replies and credentials. Saving examples requires a separate choice.
                    </small>
                  </span>
                </label>
                <label className="trace-retention">
                  Keep traces for
                  <select
                    value={snapshot.days}
                    disabled={busy}
                    onChange={(event) => settings(snapshot.enabled, Number(event.target.value))}
                  >
                    {retention.map((days) => (
                      <option value={days} key={days}>
                        {days} days
                      </option>
                    ))}
                  </select>
                </label>
                <p>
                  Relay keeps up to 100 recent traces. Turning recording off keeps saved traces until they
                  expire or you delete them. It also turns off workflow learning.
                </p>
              </section>
              <div className="memory-row">
                <button
                  className="btn"
                  ref={learn}
                  aria-haspopup="dialog"
                  disabled={busy}
                  onClick={() => showLearning(true)}
                >
                  Workflow learning
                </button>
                <p>Compare examples from completed runs.</p>
              </div>
              {learning && (
                <WorkflowLearning
                  space={space}
                  name={name}
                  close={() => {
                    showLearning(false)
                    trigger.current = learn.current
                    void request({ action: 'inspect' })
                  }}
                />
              )}
              <section aria-label="Recent traces">
                <div className="memory-row">
                  <h2>Recent traces · {snapshot.runs.length}</h2>
                  {!!snapshot.runs.length && (
                    <button
                      className="btn memory-danger"
                      disabled={busy}
                      onClick={() => confirm({ action: 'forget', id: '*', expected: snapshot.revision })}
                    >
                      Delete all traces
                    </button>
                  )}
                </div>
                {!snapshot.runs.length && (
                  <div className="memory-empty">
                    <Activity size={24} />
                    <h3>No traces saved here</h3>
                    <p>
                      {snapshot.enabled
                        ? 'After a run starts, refresh to see its trace.'
                        : 'Turn on recording to inspect future runs.'}
                    </p>
                  </div>
                )}
                {snapshot.runs.map((run) => (
                  <RunDetails
                    key={run.id}
                    run={run}
                    busy={busy}
                    remove={() => confirm({ action: 'forget', id: run.id, expected: snapshot.revision })}
                  />
                ))}
              </section>
            </div>
            {review && (
              <section className="memory-review">
                <h2 id={description + '-review'}>
                  {review.action === 'settings'
                    ? 'Keep traces for ' + review.days + ' days?'
                    : selected
                      ? 'Delete this trace?'
                      : 'Delete all traces in this workspace?'}
                </h2>
                {selected && (
                  <p>
                    {title(selected)} · {stamp.format(selected.startedAt)} · <bdi>{selected.id}</bdi>
                  </p>
                )}
                <p>
                  {review.action === 'settings'
                    ? 'Older traces will be permanently deleted.'
                    : 'This permanently removes the selected traces.'}{' '}
                  Related workflow examples and saved workflows will also be deleted. Your original work stays
                  in place.
                </p>
                <div className="memory-actions">
                  <button
                    className="btn"
                    ref={cancel}
                    aria-describedby={description + '-review'}
                    disabled={busy}
                    onClick={back}
                  >
                    Cancel
                  </button>
                  <button className="btn memory-danger" disabled={busy} onClick={() => void request(review)}>
                    {review.action === 'settings' ? 'Shorten retention' : 'Confirm deletion'}
                  </button>
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </dialog>,
    document.body,
  )
}
