import type { resultContext } from '../../server/result-context.mjs'
import './move-brief.css'

export function DestinationContext({
  context,
  inspected,
  onInspect,
}: {
  context: ReturnType<typeof resultContext>
  inspected: boolean
  onInspect: () => void
}) {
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
