import { useEffect, useState } from 'react'
import { useDesign } from '../design/WorkspaceDesign'
import AppSessions from '../frontends/AppSessions'
import FieldDrafts from '../frontends/FieldDrafts'
import { deskRequest } from './data'
import './app-recovery.css'

type Address = { component: string; api: string }
type Store = Address & { revision: number; backups: { revision: number; savedAt: number }[] }
type Review = Address & { revision: number; target: number; current: object; previous: object }

function DataPreview({ data }: { data: object }) {
  const fields = Object.entries(data)
  return (
    <>
      {!fields.length && <p>Empty</p>}
      <dl>
        {fields.slice(0, 12).map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>
              {Array.isArray(value)
                ? value.length + (value.length === 1 ? ' item' : ' items')
                : value && typeof value === 'object'
                  ? Object.keys(value).length + ' fields'
                  : String(value ?? 'Empty')}
            </dd>
          </div>
        ))}
      </dl>
      {fields.length > 12 && <p>Showing 12 of {fields.length} fields</p>}
      <details>
        <summary>All saved values</summary>
        <pre>{JSON.stringify(data, null, 2)}</pre>
      </details>
    </>
  )
}

export default function AppRecovery({ space, expanded = false }: { space: string; expanded?: boolean }) {
  const active = useDesign()?.frontend.active
  const [open, setOpen] = useState(expanded)
  return (
    <section className="app-recovery" aria-label="App data history">
      {!active && <AppSessions key={'sessions' + space} space={space} />}
      {!active && <FieldDrafts key={space} space={space} />}
      {!expanded && (
        <button className="btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide recovery' : 'Recover app data'}
        </button>
      )}
      {open && <History key={space} space={space} />}
    </section>
  )
}

function History({ space }: { space: string }) {
  const frontend = useDesign()?.frontend
  function label({ component, api }: Address) {
    if (frontend && frontend.id === component) {
      const version = frontend.versions.find((v) =>
        v.app.apis.some((a) => a.id === api && a.resources.includes('store')),
      )
      if (version) return version.app.name + ' · ' + api
    }
    return component + ' · ' + api
  }
  const [stores, show] = useState<Store[]>([])
  const [review, inspect] = useState<Review>()
  const [status, inform] = useState('')
  const [busy, wait] = useState(true)
  const [error, fail] = useState('')
  const [attempt, refresh] = useState(0)
  useEffect(() => {
    const job = new AbortController()
    wait(true)
    fail('')
    inspect(undefined)
    show([])
    void deskRequest('/recovery', { space, action: 'list' }, job.signal)
      .then(({ result }) => {
        if (!job.signal.aborted) show(result)
      })
      .catch((e) => {
        if (!job.signal.aborted) fail(e.message)
      })
      .finally(() => {
        if (!job.signal.aborted) wait(false)
      })
    return () => job.abort()
  }, [space, attempt])
  async function request({ component, api }: Address, target: number, revision?: number) {
    if (busy) return
    wait(true)
    inform('')
    fail('')
    try {
      const { result } = await deskRequest('/recovery', {
        space,
        component,
        api,
        target,
        revision,
        action: revision ? 'restore' : 'inspect',
      })
      if (revision) {
        inform(
          'Restored ' +
            api +
            ' as v' +
            result.revision +
            '. Reopen or reload the app to see the restored data. Save any unfinished work first.',
        )
        refresh((n) => n + 1)
      } else inspect({ component, api, target, ...result })
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Could not open app data. Refresh and try again.')
    } finally {
      wait(false)
    }
  }
  return (
    <div>
      <p>
        Each tool keeps up to ten earlier versions of its saved data on this device. Restoring one leaves the
        app design and other tools alone.
      </p>
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Opening app data…</p>}
      {review ? (
        <>
          <strong>{label(review)}</strong>
          <div className="app-compare">
            <div>
              Current · v{review.revision}
              <DataPreview data={review.current} />
            </div>
            <div>
              Replace with · v{review.target}
              <DataPreview data={review.previous} />
            </div>
          </div>
          <p>Relay will keep the current data as a backup.</p>
          <button
            className="btn primary"
            disabled={busy || !!error}
            onClick={() => request(review, review.target, review.revision)}
          >
            Restore data v{review.target}
          </button>
          <button className="btn" disabled={busy} onClick={() => refresh((n) => n + 1)}>
            Back to backups
          </button>
        </>
      ) : (
        <>
          {stores.map((store) => (
            <div key={JSON.stringify([store.component, store.api])}>
              <strong>
                {label(store)} · current v{store.revision}
              </strong>
              {store.backups.length === 0 && <p>No earlier versions yet.</p>}
              {store.backups.map((b) => (
                <div key={b.revision}>
                  <button className="btn" disabled={busy} onClick={() => request(store, b.revision)}>
                    Review data v{b.revision}
                  </button>{' '}
                  {new Date(b.savedAt).toLocaleString()}
                </div>
              ))}
            </div>
          ))}
          {!error && !busy && !stores.length && <p>No saved app data in this workspace yet.</p>}
          <button className="btn" disabled={busy} onClick={() => refresh((n) => n + 1)}>
            Refresh backups
          </button>
        </>
      )}
    </div>
  )
}
