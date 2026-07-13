import { useId } from 'react'
import { taskEvidence, type TaskEvidence } from '../../server/evidence.mjs'

type Props = { evidence?: TaskEvidence | null }

export function referenceError(evidence?: TaskEvidence | null): string | undefined {
  try {
    taskEvidence(evidence)
  } catch (error) {
    return error instanceof Error ? error.message : 'Review or remove the attached reference.'
  }
}

const sources = { files: 'Files', github: 'GitHub', terminal: 'Terminal' }

function Source({ evidence: { kind, edited } }: { evidence: TaskEvidence }) {
  const name = typeof kind === 'string' && Object.hasOwn(sources, kind) ? sources[kind] : 'Unknown source'
  return (
    <span className="rd-muted">
      {name} · Untrusted{edited === true && ' · Edited'}
    </span>
  )
}

export function ReferenceEditor({
  evidence,
  onChange,
}: Props & { onChange: (value: TaskEvidence | null) => void }) {
  const id = useId()
  if (evidence == null) return null
  const error = referenceError(evidence)
  return (
    <div className="rd-output rd-stack rd-tight">
      <div className="rd-inline rd-wrap">
        <label className="rd-name" htmlFor={id}>
          Reference
        </label>
        <span className="rd-fill" id={id + '-source'}>
          <Source evidence={evidence} />
        </span>
        <button
          type="button"
          className="rd-link"
          aria-label="Remove reference"
          onClick={() => onChange(null)}
        >
          Remove
        </button>
      </div>
      <textarea
        id={id}
        name="evidence"
        rows={4}
        spellCheck={false}
        aria-describedby={id + '-source ' + id + '-hint' + (error ? ' ' + id + '-error' : '')}
        aria-invalid={!!error}
        value={typeof evidence.text === 'string' ? evidence.text : ''}
        onChange={(e) => onChange({ kind: evidence.kind, text: e.target.value, edited: true })}
      />
      <p className="rd-muted" id={id + '-hint'}>
        Sent separately from Context. Templates omit references.
      </p>
      {error && (
        <p className="rd-warn" id={id + '-error'} role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

export function Reference({ evidence }: Props) {
  if (evidence == null) return null
  const error = referenceError(evidence)
  return (
    <details className="rd-output">
      <summary>
        <span className="rd-name">Reference</span> · <Source evidence={evidence} />
      </summary>
      {error ? (
        <p className="rd-warn">{error}</p>
      ) : (
        <code className="rd-copy" style={{ maxHeight: '32vh', overflow: 'auto' }}>
          {evidence.text}
        </code>
      )}
    </details>
  )
}
