import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ShieldCheck } from 'lucide-react'
import { saveReviewedSession } from './sessionHistory'
import type { Frontend } from './protocol'
import { visibleJSON } from './reviewValues'
import './app-sessions.css'

// The renderer owns this exact frame. It cannot request, confirm or perform
// the save. A later frame invalidates the review even if the text is identical.
export type ReviewFrame = { checkpoint: string; current: () => boolean }

type Props = {
  frame: ReviewFrame
  space: string
  workspace: string
  app: Frontend
}

export function SessionReview(props: Props) {
  const [snapshot, inspect] = useState<Props>()
  const [saved, mark] = useState<ReviewFrame>()
  return (
    <div className="session-manual">
      <span role="status">
        {saved === props.frame
          ? 'Local copy saved. Session saving stays paused.'
          : 'Session saving paused to keep action results private.'}
      </span>
      <button
        className="btn"
        type="button"
        aria-haspopup="dialog"
        onClick={(e) => {
          if (e.isTrusted && props.frame.current()) inspect(props)
        }}
      >
        Review session
      </button>
      {snapshot && (
        <Review
          {...snapshot}
          stale={props.frame !== snapshot.frame || props.space !== snapshot.space}
          close={(kept) => {
            if (kept) mark(snapshot.frame)
            inspect(undefined)
          }}
        />
      )}
    </div>
  )
}

function Review({
  app,
  frame,
  space,
  workspace,
  stale,
  close,
}: Props & { stale: boolean; close: (saved?: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const saving = useRef(false)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    cancel.current?.focus({ preventScroll: true })
    return () => element.close()
  }, [])
  async function save() {
    if (saving.current || stale) return
    if (!dialog.current?.open || !frame.current()) {
      fail('The open session changed. Cancel and review it again.')
      return
    }
    saving.current = true
    fail('')
    wait(true)
    try {
      const ok = await saveReviewedSession(space, app, frame.checkpoint)
      if (ok) close(true)
      else
        fail(
          'Could not save this copy. Your session is still open. Free browser storage and try again, or select and copy the data below.',
        )
    } finally {
      saving.current = false
      wait(false)
    }
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="field-dialog session-dialog session-review"
      aria-label="Review session"
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault()
      }}
      onCancel={(e) => {
        e.preventDefault()
        if (!saving.current) close()
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <header>
        <h2>
          <ShieldCheck size={20} /> Review session
        </h2>
      </header>
      <p>
        <strong>{app.name}</strong> · {workspace}
      </p>
      <p>
        Check for private information. Anyone using this browser profile can open the copy. Relay saves the
        app definition and the values below. Other results on screen won’t reopen.
      </p>
      <details>
        <summary>App definition saved with this copy</summary>
        <code dir="ltr" tabIndex={0}>
          {visibleJSON(JSON.stringify(app))}
        </code>
      </details>
      <h3>Session data</h3>
      {stale && <p role="alert">The session changed. Cancel and review the latest version.</p>}
      {error && <p role="alert">{error}</p>}
      <pre tabIndex={0} dir="ltr">
        {visibleJSON(frame.checkpoint)}
      </pre>
      <footer>
        <small>This saves one copy in App sessions. Future edits still need your review.</small>
        <button className="btn" type="button" ref={cancel} disabled={busy} onClick={() => close()}>
          Cancel
        </button>
        <button
          className="btn primary"
          type="button"
          disabled={busy || stale}
          onClick={(e) => {
            if (e.isTrusted) void save()
          }}
        >
          {busy ? 'Saving…' : 'Save local copy'}
        </button>
      </footer>
    </dialog>,
    document.body,
  )
}
