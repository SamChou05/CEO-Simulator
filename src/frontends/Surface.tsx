import { Component, lazy, Suspense, useState, type ReactNode } from 'react'
import { useDesign } from '../design/WorkspaceDesign'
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
  const app = ctx?.frontend.active
  const [ready, setReady] = useState<typeof app>()
  if (!app || !ctx) return null
  const f = ctx.frontend
  return (
    <section className="front-surface" aria-label="Workspace frontend">
      <div className="front-bar">
        <strong>{app.name}</strong>
        {f.preview && <span>Preview</span>}
        <button className="btn" onClick={edit}>
          Edit frontend
        </button>
        {f.preview ? (
          <>
            <button className="btn" onClick={f.discard}>
              Discard preview
            </button>
            <button
              className="btn primary"
              disabled={ready !== app || f.stale}
              onClick={() => {
                if (f.keep()) installed?.()
              }}
            >
              Keep frontend
            </button>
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
      <Boundary key={JSON.stringify([app, !!f.preview, ctx.project?.id])} fail={() => setReady(undefined)}>
        <Suspense fallback={<p role="status">Opening frontend…</p>}>
          <Canvas app={app} context={ctx} ready={setReady} />
        </Suspense>
      </Boundary>
    </section>
  )
}
