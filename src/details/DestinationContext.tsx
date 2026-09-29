import { useId } from 'react'
import type { resultContext } from '../../server/result-context.mjs'
import './move-brief.css'

type Choice = { checked: boolean; pending: boolean; onChange: (checked: boolean) => void }

export function DestinationContext({
  context,
  inspected,
  onInspect,
  limit,
  guidance,
}: {
  context: ReturnType<typeof resultContext>
  inspected: boolean
  onInspect: () => void
  limit: Choice
  guidance: Choice
}) {
  const hint = useId()
  const guidanceHint = useId()
  if (!context) return <p className="rd-muted">Destination context is unavailable.</p>
  const { receipt, brief, messages } = context
  const fields = [
    ['Goals', brief.goals],
    ['Constraints', brief.constraints],
    ['Conventions', brief.conventions],
  ]
  return (
    <details className="rd-move-brief">
      <summary onClick={onInspect}>Destination context</summary>
      {inspected && (
        <section className="rd-stack rd-tight" aria-label="Destination context" tabIndex={0}>
          <strong>Brief v{receipt.revision}</strong>
          {fields.map(
            ([label, text]) =>
              text && (
                <div key={label}>
                  <strong>{label}</strong>
                  <p className="rd-copy" dir="auto">
                    {text}
                  </p>
                </div>
              ),
          )}
          {!fields.some(([, text]) => text) && <p>No brief text yet.</p>}
          <strong>Recent decisions ({receipt.decisions.length})</strong>
          {receipt.decisions.map(({ id, revision }, i) => (
            <div key={id}>
              <span className="rd-muted">Decision · v{revision}</span>
              <p className="rd-copy" dir="auto">
                {brief.decisions[i]}
              </p>
            </div>
          ))}
          <label className="rd-check">
            <input
              type="checkbox"
              aria-describedby={guidanceHint}
              checked={guidance.checked}
              onChange={(e) => guidance.onChange(e.target.checked)}
            />
            Pause if guidance changes
          </label>
          <p className="rd-muted" id={guidanceHint}>
            If the destination brief or recent decisions change before first submission, only this task waits
            for your confirmation. Other work can continue.
          </p>
          {guidance.pending && (
            <div className="rd-stack rd-tight">
              <p role="alert">The context changed. Confirm the guidance above or uncheck the pause.</p>
              <button type="button" className="rd-btn rd-mini" onClick={() => guidance.onChange(true)}>
                Confirm current guidance
              </button>
            </div>
          )}
          <strong>
            {messages.length} deferred {messages.length === 1 ? 'message' : 'messages'} ready
          </strong>
          <label className="rd-check">
            <input
              type="checkbox"
              aria-describedby={hint}
              checked={limit.checked}
              onChange={(e) => limit.onChange(e.target.checked)}
            />
            Limit to current messages
          </label>
          <p className="rd-muted" id={hint}>
            {messages.length
              ? 'If selected, the first attempt can receive only deferred messages ready now and still available.'
              : 'If selected, the first attempt receives no deferred messages.'}{' '}
            Changing agents clears the limit. Later turns, including automatic replies, use the normal queue.
          </p>
          {limit.pending && (
            <div className="rd-stack rd-tight">
              <p role="alert">
                The context changed. Confirm this limit or uncheck it to allow later messages.
              </p>
              <button type="button" className="rd-btn rd-mini" onClick={() => limit.onChange(true)}>
                Confirm current limit
              </button>
            </div>
          )}
          <p className="rd-muted">
            Relay checks this context when you assign, even if you close this preview. It may change before
            work starts. Other assignments may receive deferred messages first. Destination checks still
            apply.
          </p>
        </section>
      )}
    </details>
  )
}
