import { Component, type ReactNode } from 'react'
import { TriangleAlert } from 'lucide-react'

// A stale lazy chunk after an upgrade must not unmount the workspace or
// discard the draft in a panel underneath this one.
export class PanelBoundary extends Component<{ children: ReactNode; close: () => void }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="utility" role="alert">
        <h2>
          <TriangleAlert size={18} />
          This panel couldn’t open
        </h2>
        <p>
          Close the panel to keep working. If Relay just updated, save your drafts and reload the workspace.
        </p>
        <div className="ends">
          <button className="btn" onClick={() => window.location.reload()}>
            Reload workspace
          </button>
          <button className="btn primary" onClick={this.props.close}>
            Close panel
          </button>
        </div>
      </div>
    )
  }
}
