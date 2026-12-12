import { useState } from 'react'
import { decisionWaitReason } from '../../server/decision-gates.mjs'
import { brief, briefReceipt } from '../../server/project-brief.mjs'
import type { DecisionRef } from '../types'
import { usePanel } from './context'
import { decisionById, validRevision } from './decisionHistory'
import { date } from './format'
import './move-brief.css'

type Props = { required: DecisionRef[] }

function SharedContext({ required }: Props) {
  const { p } = usePanel()
  if (p.activityStale || p.storageHold)
    return <p className="rd-warn">Shared context unverified. Wait for a fresh project snapshot.</p>
  if (!Array.isArray(p.notes)) return <p className="rd-warn">The shared brief is unavailable.</p>

  // Pair the exact dispatch text with its receipt. Never recover a missing
  // version from a note's history or the conversation that produced it.
  const current = brief(p)
  const receipt = briefReceipt(p)
  const fields = [
    ['Goals', current.goals],
    ['Constraints', current.constraints],
    ['Conventions', current.conventions],
  ]
  if (
    !validRevision(receipt.revision) ||
    fields.some(([, text]) => text !== undefined && typeof text !== 'string')
  )
    return <p className="rd-warn">The shared brief is unavailable.</p>

  const hold = decisionWaitReason(p, { decisionRefs: required })
  const recent: DecisionRef[] = receipt.decisions
  const additional = hold ? [] : required.filter((ref) => !recent.some((d) => d.id === ref.id))
  return (
    <>
      <div>
        <strong>
          <bdi>{p.name}</bdi> · Brief v{receipt.revision}
        </strong>
        <p className="rd-muted" dir="ltr">
          {p.cwd}
        </p>
      </div>
      <p className="rd-muted">
        The brief and up to ten recent decisions can change before work starts. Relay checks required versions
        separately.
      </p>
      {hold && <p className="rd-warn">Work will wait. {hold} Showing the current brief only.</p>}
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
      {!fields.some(([, text]) => text) && <p className="rd-muted">No brief text yet.</p>}
      <strong>Recent decisions ({recent.length})</strong>
      {[...recent, ...additional].map(({ id, revision }, index) => {
        const note = decisionById(p.notes, id)
        const at = note?.updatedAt ?? note?.at
        const extra = index >= recent.length
        const pinned = !hold && required.some((ref) => ref.id === id && ref.revision === revision)
        return (
          <div key={id}>
            <span className="rd-muted">
              {extra ? 'Required separately' : pinned ? 'Also required' : 'Decision'} · v{revision}
              {at && Number.isFinite(at) ? ' · ' + date(at) : ''}
            </span>
            <p className="rd-copy" dir="auto">
              {extra ? note?.text : current.decisions[index]}
            </p>
          </div>
        )
      })}
    </>
  )
}

export function MoveBrief({ required }: Props) {
  const [expanded, setExpanded] = useState(false)
  return (
    <details className="rd-move-brief" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>Preview shared brief and decisions</summary>
      {expanded && (
        <section
          className="rd-stack rd-tight"
          aria-label="Shared project context"
          aria-live="off"
          tabIndex={0}
        >
          <SharedContext required={required} />
        </section>
      )}
    </details>
  )
}
