import { useRef, useState } from 'react'
import type { Panel, Project, Snapshot } from './types'
import { unique } from './records'
import './draft-departure.css'

type Departure = {
  draft: string
  proceed: () => void
  snapshot?: Snapshot
  caller?: Panel
  destination?: Project
}

// Editors know whether their changes can be recovered. Include covered editors
// in the stack, without copying their text into navigation state or storage.
function unsavedDraft() {
  const forms = document.querySelectorAll<HTMLElement>('.app > .shade [data-workspace-draft]')
  const labels = new Set(Array.from(forms, (el) => el.dataset.workspaceDraft))
  if (labels.size > 1) return 'drafts'
  return labels.values().next().value
}

export function useDraftDeparture(snapshot?: Snapshot, caller?: Panel) {
  const [pending, setPending] = useState<Departure>()
  const approved = useRef(false)
  const cancel = () => setPending(undefined)
  function guard(proceed: () => void, destination?: Project) {
    if (!caller || approved.current) return false
    const draft = unsavedDraft()
    if (!draft) return false
    setPending({ draft, proceed, snapshot, caller, destination })
    return true
  }
  // A page switch only needs its original project. Streaming chat updates
  // can continue while deciding. Recheck the exact snapshot for a specific
  // search result, which may depend on a particular turn or account.
  const destination = pending?.destination
  const latest = destination && unique(snapshot?.projects ?? [], destination.id)
  const stale =
    pending &&
    (caller !== pending.caller ||
      (destination
        ? !latest || latest.cwd !== destination.cwd || !!latest.demo !== !!destination.demo
        : snapshot !== pending.snapshot))
  const dialog = pending && (
    <div
      className="shade draft-departure"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          event.preventDefault()
          cancel()
        }
      }}
    >
      <section
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="departure-title"
        aria-describedby="departure-detail"
        data-active-layer="departure"
        tabIndex={-1}
      >
        <h2 id="departure-title">Discard unsaved changes?</h2>
        <p id="departure-detail" role="status">
          {stale
            ? 'The workspace changed. Choose your destination again.'
            : 'Leaving now will discard your unsaved ' + pending.draft + '.'}
        </p>
        <div>
          <button className="btn" autoFocus onClick={cancel}>
            Return to draft
          </button>
          {!stale && (
            <button
              className="btn"
              onClick={() => {
                cancel()
                approved.current = true
                try {
                  pending.proceed()
                } finally {
                  approved.current = false
                }
              }}
            >
              Discard and continue
            </button>
          )}
        </div>
      </section>
    </div>
  )
  return { guard, cancel, dialog }
}
