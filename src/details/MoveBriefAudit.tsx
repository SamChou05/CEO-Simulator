import type { Attempt, DetailProps, MoveNote } from '../types'
import { BriefVersion, validReceipt } from './BriefReceipt'
import { decisionById, textAt } from './decisionHistory'

// Compare the server's two receipts, never the current project or the
// previous agent's dispatch. A decision can change without a brief edit.
export function compareBrief(before: Attempt['brief'], after: Attempt['brief']) {
  if (!validReceipt(before) || !validReceipt(after) || before.revision > after.revision) return
  const from = new Map(before.decisions.map(({ id, revision }) => [id, revision]))
  const to = new Map(after.decisions.map(({ id, revision }) => [id, revision]))
  const rows = [...new Set([...from.keys(), ...to.keys()])].map((id) => ({
    id,
    prior: from.get(id),
    next: to.get(id),
  }))
  if (rows.some(({ prior, next }) => prior && next && prior > next)) return
  const changes = rows.filter(({ prior, next }) => prior !== next)
  const reordered = !changes.length && before.decisions.some(({ id }, i) => id !== after.decisions[i].id)
  return {
    before: before.revision,
    after: after.revision,
    changes,
    reordered,
    changed: before.revision !== after.revision || changes.length > 0 || reordered,
  }
}

type Props = Pick<DetailProps, 'p' | 'open'> & {
  audit: NonNullable<ReturnType<typeof compareBrief>>
  previewMatched?: MoveNote['previewMatched']
}

export function MoveBriefAudit({ p, open, audit, previewMatched }: Props) {
  const { before, after, changes, reordered } = audit
  return (
    <details>
      <summary>Compare shared context</summary>
      <div className="rd-stack rd-tight">
        {previewMatched === true && <span className="rd-muted">Preview matched when saved</span>}
        <strong>
          {before === after ? 'Reassignment and dispatch' : 'At reassignment'} · Brief v{before}
        </strong>
        <BriefVersion p={p} revision={before} />
        {before !== after && (
          <>
            <strong>At dispatch · Brief v{after}</strong>
            <BriefVersion p={p} revision={after} />
          </>
        )}
        <strong>Recent decisions</strong>
        {!changes.length ? (
          <span className="rd-muted">
            {reordered ? 'Same versions in a different order.' : 'No version changes.'}
          </span>
        ) : (
          <span className="rd-muted">
            Changes to the ten most recent decisions. Required decisions are tracked separately.
          </span>
        )}
        {changes.map(({ id, prior, next }) => {
          const note = decisionById(p.notes, id)
          return (
            <div key={id}>
              <strong>{!prior ? 'Added' : !next ? 'No longer included' : 'Changed'}</strong>
              {prior && (
                <p className="rd-copy">
                  At reassignment · v{prior} · <bdi>{textAt(note, prior) || 'Decision text unavailable'}</bdi>
                </p>
              )}
              {next && (
                <p className="rd-copy">
                  At dispatch · v{next} · <bdi>{textAt(note, next) || 'Decision text unavailable'}</bdi>
                </p>
              )}
              {note && (
                <button type="button" className="rd-link" onClick={() => open({ kind: 'brief', id })}>
                  Open decision
                </button>
              )}
            </div>
          )
        })}
        <button type="button" className="rd-link" onClick={() => open({ kind: 'brief' })}>
          Open current brief
        </button>
      </div>
    </details>
  )
}
