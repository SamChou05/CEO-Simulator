import type { Attempt, DetailProps } from '../types'
import { decisionById, textAt, validRevision } from './decisionHistory'

type Props = Pick<DetailProps, 'p' | 'open'> & { receipt: NonNullable<Attempt['brief']> }

export function BriefReceipt({ p, open, receipt }: Props) {
  const current = p.briefRevision ?? 1
  const previous = p.briefHistory?.filter((item) => item.revision === receipt.revision)
  const data =
    !validRevision(receipt.revision) || !validRevision(current)
      ? undefined
      : receipt.revision === current
        ? p.brief
        : receipt.revision < current && previous?.length === 1
          ? previous[0].brief
          : undefined
  return (
    <details>
      <summary>
        Project brief at dispatch · v{receipt.revision}
        {receipt.revision !== current && ' · Now v' + current}
      </summary>
      <div className="rd-stack rd-tight">
        {!data ? (
          <p className="rd-muted">This brief version is unavailable.</p>
        ) : (
          <>
            {(['goals', 'constraints', 'conventions'] as const).map((field) =>
              data[field] ? (
                <div key={field}>
                  <span className="rd-muted">{field[0].toUpperCase() + field.slice(1)}</span>
                  <p className="rd-copy">{data[field]}</p>
                </div>
              ) : null,
            )}
            {!Object.values(data).some(Boolean) && <span className="rd-muted">No brief text yet.</span>}
          </>
        )}
        {receipt.decisions.length > 0 && <span className="rd-muted">Recent decisions included</span>}
        {receipt.decisions.map((ref) => {
          const note = decisionById(p.notes, ref.id)
          return (
            <button
              type="button"
              key={ref.id}
              className="rd-link"
              disabled={!note}
              onClick={() => open({ kind: 'brief', id: ref.id })}
            >
              <span className="rd-copy">
                v{ref.revision}
                {note?.withdrawn
                  ? ' · Since withdrawn'
                  : note && (note.revision ?? 1) !== ref.revision
                    ? ' · Since edited'
                    : ''}
                {' · '}
                {textAt(note, ref.revision) || 'Decision text unavailable'}
              </span>
            </button>
          )
        })}
        <button className="rd-link" type="button" onClick={() => open({ kind: 'brief' })}>
          Open current brief
        </button>
      </div>
    </details>
  )
}
