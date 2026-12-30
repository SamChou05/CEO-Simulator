import { Component, lazy, Suspense, useState, type ReactNode } from 'react'
import { useDesign } from '../design/WorkspaceDesign'
import type { Frontend } from './protocol'
import './frontend.css'
const Canvas = lazy(() => import('./Canvas'))
class Boundary extends Component<{ children: ReactNode; fail: () => void }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch() {
    this.props.fail()
  }
  render() {
    return this.state.failed ? (
      <p role="alert">Could not display this workspace. Restore the built-in view or edit its source.</p>
    ) : (
      this.props.children
    )
  }
}

export function FrontendSurface({ edit, installed }: { edit: () => void; installed?: () => void }) {
  const ctx = useDesign()
  if (!ctx?.frontend.active) return null
  const scope = ctx.frontend.draftScope
  return <Sessions key={scope} context={ctx} edit={edit} installed={installed} />
}

type Session = { app: Frontend; key?: string; stamp: number }
type Host = { context: NonNullable<ReturnType<typeof useDesign>>; edit: () => void; installed?: () => void }
function Sessions(props: Host) {
  const { enabled, preview, versions } = props.context.frontend
  const current: Session | undefined = enabled ? versions[0] : undefined
  // Keep at most one earlier live session for work such as unsaved lists
  // created by clicking buttons. It has no authority to run approved actions.
  const [former, remember] = useState<Session>()
  const [back, returnTo] = useState(false)
  const key = (s: Pick<Session, 'app' | 'key'>) => JSON.stringify([s.key, s.app])
  const previous = former && current && key(former) !== key(current) ? former : undefined
  const showPrevious = !!previous && back && !preview
  return (
    <>
      {previous && (
        <FrontendView
          key={key(previous)}
          {...props}
          app={previous.app}
          earlier={previous.stamp}
          hidden={!showPrevious}
          switchSession={() => returnTo(false)}
        />
      )}
      {current && (
        <FrontendView
          key={key(current)}
          {...props}
          app={current.app}
          hidden={!!preview || showPrevious}
          switchSession={previous ? () => returnTo(true) : undefined}
        />
      )}
      {preview && (
        <FrontendView
          key={key(preview)}
          {...props}
          app={preview.app}
          replacing={!!previous}
          installed={() => {
            remember(current)
            returnTo(false)
            props.installed?.()
          }}
        />
      )}
    </>
  )
}

function FrontendView({
  app,
  context: ctx,
  hidden,
  earlier,
  switchSession,
  replacing,
  edit,
  installed,
}: {
  app: Frontend
  hidden?: boolean
  earlier?: number
  switchSession?: () => void
  replacing?: boolean
  context: NonNullable<ReturnType<typeof useDesign>>
  edit: () => void
  installed?: () => void
}) {
  const [ready, setReady] = useState<Frontend>()
  const [confirmed, confirm] = useState(false)
  const f = ctx.frontend
  const personal = ctx.space?.startsWith('custom-')
  const { disconnected, changed, needsConsent } = f.storageChanges
  const keep = (
    <button
      className="btn primary"
      disabled={ready !== app || f.stale || (needsConsent && !confirmed)}
      onClick={() => {
        if (f.keep(confirmed ? f.preview : undefined)) installed?.()
      }}
    >
      {personal ? 'Use this app' : 'Keep frontend'}
    </button>
  )
  return (
    <section
      className="front-surface"
      aria-label={earlier ? 'Previous session' : 'Workspace frontend'}
      hidden={hidden}
      style={hidden ? { display: 'none' } : undefined}
    >
      {earlier ? (
        <div className="front-bar">
          <strong>{app.name} · Previous session</strong>
          <button className="btn" onClick={switchSession}>
            Back to current app
          </button>
          <span>
            Copy any work you need. External actions are off. This session closes on reload, leaving the app
            or installing another design.
          </span>
        </div>
      ) : (
        <>
          <div className="front-bar">
            <strong>{app.name}</strong>
            {f.preview && <span>Preview</span>}
            {switchSession && (
              <button className="btn" onClick={switchSession}>
                Previous session
              </button>
            )}
            <button className="btn" onClick={edit}>
              {personal ? 'Edit app' : 'Edit frontend'}
            </button>
            {f.preview ? (
              <>
                <button className="btn" onClick={f.discard}>
                  Discard preview
                </button>
                {(!needsConsent || f.stale) && keep}
              </>
            ) : (
              <button className="btn" onClick={f.toggle}>
                Use built-in view
              </button>
            )}
          </div>
          {f.temporary && <p role="alert">Only saved in memory. Browser storage is unavailable.</p>}
          {(f.error || f.stale) && (
            <p role="alert">{f.error || 'This workspace changed in another window. Discard the preview.'}</p>
          )}
          {f.preview && (
            <aside className="front-preview-note" aria-label="Preview information">
              <p>
                Your preview stays open when you install it. Use Field drafts to bring earlier edits into this
                design.
              </p>
              {replacing && <p>Installing closes the oldest session. Field drafts stay available.</p>}
              {needsConsent && !f.stale && (
                <div className="front-storage-review">
                  <div role="alert">
                    <strong>Persistent storage changes</strong>
                    {!!disconnected.length && (
                      <p>
                        This preview disconnects {disconnected.join(', ')}. Its saved data stays here. Restore
                        an earlier version to reconnect it.
                      </p>
                    )}
                    {!!changed.length && (
                      <p>
                        This preview changes how {changed.join(', ')} can use its saved data. Future approved
                        calls may change that data.
                      </p>
                    )}
                  </div>
                  <div className="front-storage-actions">
                    <label>
                      <input
                        type="checkbox"
                        checked={confirmed}
                        onChange={(event) => confirm(event.target.checked)}
                      />
                      I accept these storage changes
                    </label>
                    {keep}
                  </div>
                </div>
              )}
            </aside>
          )}
        </>
      )}
      <Boundary fail={() => setReady(undefined)}>
        <Suspense fallback={<p role="status">Opening frontend…</p>}>
          <Canvas earlier={earlier} app={app} context={ctx} ready={setReady} />
        </Suspense>
      </Boundary>
    </section>
  )
}
