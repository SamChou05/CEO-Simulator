import { ExternalLink } from 'lucide-react'
import { unique } from '../records'
import type { DetailProps, GuidanceSource } from '../types'
import { eligibleEntry } from '../../server/finding-guidance.mjs'

type Props = Pick<DetailProps, 'p' | 'open'> & { source: GuidanceSource }

// Findings have no version history. Don't navigate to a newer entry or
// an ambiguous row when viewing the provenance of an earlier decision.
export function GuidanceLink({ p, open, source }: Props) {
  const note = unique(p.notes, source.id)
  if (
    !note ||
    !eligibleEntry(note, false) ||
    note.at !== source.at ||
    (note.revision ?? 1) !== source.revision
  )
    return (
      <p className="rd-muted">
        Source finding v{source.revision} unavailable · {source.id}
      </p>
    )
  return (
    <button
      type="button"
      className="rd-link"
      title={source.id}
      onClick={() => open({ kind: 'brief', id: source.id })}
    >
      Open source finding · v{source.revision} <ExternalLink size={12} />
    </button>
  )
}
