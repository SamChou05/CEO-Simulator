import { useId } from 'react'
import { ChevronRight, Gauge } from 'lucide-react'

// Preserve the raw draft. Invalid or fractional input must never become
// a missing ceiling, including after resuming an unsent assignment.
export function parseTurnCeiling(text?: string) {
  if (!text) return undefined
  const value = Number(text)
  return /^\d+$/.test(text) && value >= 1 && value <= 1_000_000 ? value : null
}

type Props = { text?: string; change: (value: string) => void }

export function TaskCeiling({ text, change }: Props) {
  const id = useId()
  const value = parseTurnCeiling(text)
  const status =
    value === undefined
      ? 'Optional'
      : value === null
        ? 'Check value'
        : value.toLocaleString() + (value === 1 ? ' start' : ' starts')
  return (
    <details className="rd-deps">
      <summary aria-label="Assignment ceiling" aria-describedby={id}>
        <Gauge size={15} aria-hidden />
        Assignment ceiling
        <span className="rd-muted" id={id}>
          {status}
        </span>
        <ChevronRight size={14} aria-hidden />
      </summary>
      <div className="rd-stack rd-tight">
        <label className="rd-field">
          Lifetime turn ceiling
          <input
            type="text"
            inputMode="numeric"
            name="turnCeiling"
            autoComplete="off"
            placeholder="Leave blank for no assignment ceiling"
            aria-invalid={value === null}
            aria-describedby={id + '-help'}
            value={text ?? ''}
            onChange={(e) => change(e.target.value)}
          />
        </label>
        {value === null && (
          <p role="alert" className="rd-muted">
            Enter a whole number from 1 to 1,000,000 or clear the field.
          </p>
        )}
        <p className="rd-muted" id={id + '-help'}>
          Counts the first turn, retries, delegated work and automatic peer turns, including unconfirmed
          starts. The ceiling holds new starts without interrupting running turns. Manage it in Usage &amp;
          limits.
        </p>
      </div>
    </details>
  )
}
