import { Clipboard, Layers, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { discardSession, readHistory, sameSession, useSessionHistory } from './sessionHistory'
import type { AppSession } from './sessionStore'
import type { Frontend } from './protocol'
import { visibleJSON } from './reviewValues'
import './field-drafts.css'
import './app-sessions.css'

export type Recovered = { session: AppSession; prior?: { app: Frontend; stamp: number } }
type Props = {
  space: string
  current?: Frontend
  versions?: { app: Frontend; stamp: number }[]
  resumed?: boolean
  openCopy?: (copy: Recovered) => void
}

// Show the text people recognize even if the app also tracks counters or
// toggles. The exact session, including non-text data, remains available.
function asNotes(checkpoint: string) {
  const lines: string[] = []
  let length = 0
  function visit(value: unknown, depth: number, prefix: string) {
    if (depth > 12 || length > 131072) return
    if (typeof value === 'string') {
      if (value.trim()) {
        length += prefix.length + value.length + 1
        lines.push(prefix + value)
      }
    } else if (Array.isArray(value)) {
      for (const child of value) visit(child, depth + 1, depth ? '• ' : '')
    } else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) visit(child, depth + 1, prefix + key + ' — ')
    }
  }
  const data = JSON.parse(checkpoint)
  if (Array.isArray(data)) visit(data, 0, '')
  else {
    visit(data.root, 0, '')
    for (const [record, field, value] of data.records) {
      const line =
        visibleJSON(JSON.stringify(record)) +
        ' · ' +
        visibleJSON(JSON.stringify(field)) +
        ' — ' +
        visibleJSON(JSON.stringify(value))
      length += line.length + 1
      lines.push(line)
    }
  }
  return length <= 131072 ? lines.join('\n') || undefined : undefined
}

export default function AppSessions(props: Props) {
  const { space } = props
  const [selected, select] = useState<AppSession>()
  const { copies, unavailable, temporary } = useSessionHistory(space, !!selected)
  if (!copies.length && !selected && !unavailable) return null
  return (
    <div className="field-history">
      <button
        type="button"
        className="btn"
        aria-haspopup="dialog"
        disabled={!copies.length}
        onClick={() => select(copies[0])}
      >
        <Layers size={14} /> App sessions ({copies.length})
      </button>
      {temporary ? (
        <span role="alert">Some sessions are only in this tab. Copy your work before reloading.</span>
      ) : unavailable ? (
        <span role="alert">This browser cannot read saved app sessions.</span>
      ) : (
        <span>Open a separate copy of earlier work.</span>
      )}
      {selected && <Review {...props} copies={copies} item={selected} select={select} />}
    </div>
  )
}

function Review({
  space,
  current,
  versions,
  openCopy,
  resumed,
  copies,
  item,
  select,
}: Props & { copies: AppSession[]; item: AppSession; select: (s?: AppSession) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [deleting, confirm] = useState(false)
  const [message, inform] = useState('')
  const stale = !copies.some((s) => sameSession(item, s))
  const same = !!current && JSON.stringify(current) === item.signature
  // Only run code already validated by the app library. A session's signature
  // is for comparison only, never a source of executable code.
  const prior = (!same && versions?.find((v) => v && JSON.stringify(v.app) === item.signature)) || undefined
  const [raw, showRaw] = useState(false)
  const notes = asNotes(item.checkpoint)
  const values = raw || !notes ? item.checkpoint : notes
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  async function apply() {
    if (busy || stale) return
    setBusy(true)
    try {
      if (deleting) {
        if (!(await discardSession(space, item))) throw Error()
        select()
      } else if (openCopy && (same || prior)) {
        const latest = await readHistory(space)
        if (!latest.copies.some((s) => sameSession(s, item))) throw Error()
        openCopy({ session: item, prior })
        select()
      }
    } catch {
      inform('This session changed or storage is unavailable. Reopen App sessions to check.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      className="field-dialog session-dialog"
      aria-label="App sessions"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) select()
      }}
    >
      <header>
        <h2>App sessions</h2>
        <button
          type="button"
          className="icon-btn"
          aria-label="Close app sessions"
          disabled={busy}
          onClick={() => select()}
        >
          <X size={18} />
        </button>
      </header>
      <p>
        These copies stay in this browser. Opening one keeps your current work open and never repeats a button
        click.
      </p>
      <label>
        Choose a session
        <select
          disabled={busy}
          value={stale ? '' : item.id}
          onChange={(e) => {
            select(copies.find((s) => s.id === e.target.value))
            confirm(false)
            showRaw(false)
            inform('')
          }}
        >
          {stale && (
            <option value="" disabled>
              Choose the latest copy
            </option>
          )}
          {copies.map((s, i) => (
            <option value={s.id} key={s.id}>
              {i + 1} · {s.reviewed && 'Reviewed copy · '}
              {s.app} · {new Date(s.updated).toLocaleString()}
            </option>
          ))}
        </select>
      </label>
      <small className="session-time">Last edit · {new Date(item.updated).toLocaleString()}</small>
      {item.reviewed && (
        <p>
          <strong>Reviewed copy.</strong> This can include private action results. Session saving will stay
          paused when you open it.
        </p>
      )}
      {stale && (
        <p role="alert">This session changed in another window. Select a current copy to continue.</p>
      )}
      <div className="session-values">
        <strong>{notes && !raw ? 'Text preview' : 'Session data'}</strong>
        {notes && (
          <button type="button" className="field-remove" onClick={() => showRaw(!raw)}>
            {raw ? 'Show text' : 'Show JSON'}
          </button>
        )}
        <button
          className="btn"
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(values)
              inform('Copied session data.')
            } catch {
              inform('Select the text below to copy it manually.')
            }
          }}
        >
          <Clipboard size={14} /> Copy data
        </button>
      </div>
      <pre className={notes && !raw ? 'session-notes' : undefined} tabIndex={0} dir="auto">
        {values}
      </pre>
      {message && <p role="status">{message}</p>}
      {deleting ? (
        <footer>
          <strong>Delete this session from recovery?</strong>
          <button type="button" disabled={busy} className="btn" onClick={() => confirm(false)}>
            Cancel
          </button>
          <button type="button" disabled={busy || stale} className="btn" onClick={apply}>
            Delete session
          </button>
        </footer>
      ) : (
        <>
          <footer>
            <small>
              {resumed
                ? 'Close the resumed session before opening another copy.'
                : !openCopy
                  ? 'Open the matching app to resume this work.'
                  : same
                    ? item.reviewed
                      ? 'Review any further changes before saving a new copy.'
                      : 'Your next edit starts a separate copy.'
                    : prior
                      ? 'This uses an earlier design. It can open separately with external actions off.'
                      : 'This session belongs to another design. Copy the data or reopen its original design.'}
            </small>
            {openCopy && (same || prior) && (
              <button type="button" disabled={busy || stale} className="btn primary" onClick={apply}>
                {same ? 'Resume session' : 'Open earlier app'}
              </button>
            )}
          </footer>
          <button
            type="button"
            disabled={busy || stale}
            className="field-remove"
            onClick={() => confirm(true)}
          >
            Remove this session
          </button>
        </>
      )}
    </dialog>
  )
}
