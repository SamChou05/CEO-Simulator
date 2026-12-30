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
  const [edited, markEdited] = useState<Frontend>()
  if (!ctx?.frontend.active) return null
  const { current, enabled, preview, active } = ctx.frontend
  const personal = ctx.space?.startsWith('custom-')
  // Keep the installed app mounted behind a personal workspace preview. Discarding
  // a proposed replacement should bring the user back to the same live form.
  const keepMounted = personal && enabled && current
  const base = keepMounted ? current : !preview ? active : undefined
  const props = { context: ctx, edit, installed }
  return (
    <>
      {base && (
        <FrontendView
          key={JSON.stringify([ctx.space, ctx.project?.id, base])}
          {...props}
          app={base}
          hidden={!!preview}
          onEdit={personal ? () => markEdited(base) : undefined}
        />
      )}
      {preview && (
        <FrontendView key={preview.key} {...props} app={active} hasInputs={!!base && edited === base} />
      )}
    </>
  )
}

function FrontendView({
  app,
  context: ctx,
  hidden,
  onEdit,
  hasInputs,
  edit,
  installed,
}: {
  app: Frontend
  hidden?: boolean
  onEdit?: () => void
  hasInputs?: boolean
  context: NonNullable<ReturnType<typeof useDesign>>
  edit: () => void
  installed?: () => void
}) {
  const [ready, setReady] = useState<Frontend>()
  const [confirmed, confirm] = useState(false)
  const f = ctx.frontend
  const personal = ctx.space?.startsWith('custom-')
  const [acceptReset, acknowledge] = useState(false)
  const { disconnected, changed, needsConsent } = f.storageChanges
  const keep = (
    <button
      className="btn primary"
      disabled={ready !== app || (hasInputs && !acceptReset) || f.stale || (needsConsent && !confirmed)}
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
      aria-label="Workspace frontend"
      hidden={hidden}
      style={hidden ? { display: 'none' } : undefined}
      onInput={onEdit}
    >
      <div className="front-bar">
        <strong>{app.name}</strong>
        {f.preview && <span>Preview</span>}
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
            {personal
              ? 'This is a preview. Test inputs reset when you install the app.'
              : 'Unsaved preview inputs and interactions reset when you keep this frontend.'}
          </p>
          {hasInputs && (
            <div className="front-storage-review">
              <p>You edited the current app. Discard this preview to go back and save your work.</p>
              <label>
                <input
                  type="checkbox"
                  checked={acceptReset}
                  onChange={(event) => acknowledge(event.target.checked)}
                />{' '}
                I’m ready to reset unsaved inputs
              </label>
            </div>
          )}
          {needsConsent && !f.stale && (
            <div className="front-storage-review">
              <div role="alert">
                <strong>Persistent storage changes</strong>
                {!!disconnected.length && (
                  <p>
                    This preview disconnects {disconnected.join(', ')}. Its saved data stays here. Restore an
                    earlier version to reconnect it.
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
      <Boundary fail={() => setReady(undefined)}>
        <Suspense fallback={<p role="status">Opening frontend…</p>}>
          <Canvas app={app} context={ctx} ready={setReady} />
        </Suspense>
      </Boundary>
    </section>
  )
}
