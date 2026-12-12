import { identifier } from '../../server/attempt-evidence.mjs'
import type { Attempt, DetailProps, Project } from '../types'
import { decisionById, textAt, validRevision } from './decisionHistory'

type Props = Pick<DetailProps, 'p' | 'open'> & { receipt: NonNullable<Attempt['brief']> }

export function validReceipt(receipt?: Attempt['brief']): receipt is Props['receipt'] {
  if (!receipt || !validRevision(receipt.revision) || !Array.isArray(receipt.decisions)) return false
  const { decisions } = receipt
  return (
    decisions.length <= 10 &&
    decisions.every((ref) => identifier(ref?.id) && validRevision(ref.revision)) &&
    new Set(decisions.map((ref) => ref.id)).size === decisions.length
  )
}

const fields = ['goals', 'constraints', 'conventions'] as const

export function BriefVersion({ p, revision }: { p: Project; revision: number }) {
  const { briefRevision: current = 1, briefHistory = [] } = p
  const previous = Array.isArray(briefHistory) && briefHistory.filter((item) => item?.revision === revision)
  const data =
    validRevision(current) &&
    previous &&
    (revision === current && !previous.length
      ? p.brief
      : revision < current && previous.length === 1
        ? previous[0].brief
        : undefined)
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    fields.some((key) => data[key] !== undefined && typeof data[key] !== 'string')
  )
    return <p className="rd-muted">This brief version is unavailable.</p>
  if (!fields.some((key) => data[key])) return <span className="rd-muted">No brief text yet.</span>
  return fields.map((field) =>
    data[field] ? (
      <div key={field}>
        <span className="rd-muted">{field[0].toUpperCase() + field.slice(1)}</span>
        <p className="rd-copy" dir="auto">
          {data[field]}
        </p>
      </div>
    ) : null,
  )
}

export function BriefReceipt({ p, open, receipt }: Props) {
  if (!validReceipt(receipt)) return <span className="rd-muted">Project brief at dispatch unavailable.</span>
  const { briefRevision: current = 1 } = p
  return (
    <details>
      <summary>
        Project brief at dispatch · v{receipt.revision}
        {validRevision(current) && receipt.revision !== current && ' · Now v' + current}
      </summary>
      <div className="rd-stack rd-tight">
        <BriefVersion p={p} revision={receipt.revision} />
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
