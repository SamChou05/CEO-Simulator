import { useId } from 'react'
import type { resultContext } from '../../server/result-context.mjs'
import './move-brief.css'

export function DestinationContext({
  context,
  inspected,
  onInspect,
  limited,
  pending,
  onLimit,
}: {
  context: ReturnType<typeof resultContext>
  inspected: boolean
  onInspect: () => void
  limited: boolean
  pending: boolean
  onLimit: (checked: boolean) => void
}) {
  const hint = useId()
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
          <strong>
            {messages.length} deferred {messages.length === 1 ? 'message' : 'messages'} ready
          </strong>
          <label className="rd-check">
            <input
              type="checkbox"
              aria-describedby={hint}
              checked={limited}
              onChange={(e) => onLimit(e.target.checked)}
            />
            Limit to current messages
          </label>
          <p className="rd-muted" id={hint}>
            {messages.length
              ? 'If selected, the first attempt can receive only deferred messages ready now and still available.'
              : 'If selected, the first attempt receives no deferred messages.'}{' '}
            Changing agents clears the limit. Later turns, including automatic replies, use the normal queue.
          </p>
          {pending && (
            <div className="rd-stack rd-tight">
              <p role="alert">
                The context changed. Confirm this limit or uncheck it to allow later messages.
              </p>
              <button type="button" className="rd-btn rd-mini" onClick={() => onLimit(true)}>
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
