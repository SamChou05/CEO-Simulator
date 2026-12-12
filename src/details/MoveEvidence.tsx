import { useState } from 'react'
import { ChevronRight, History } from 'lucide-react'
import { evidenceLimit, moveEvidenceOptions, type EvidenceOption } from '../../server/move-evidence.mjs'
import type { Task, Worker } from '../types'
import './move-evidence.css'

// Stay in this task panel. Navigating to another panel would discard the draft.
function inspect(button: HTMLButtonElement, row: EvidenceOption) {
  const attr = row.kind === 'check' ? 'data-check-run' : 'data-attempt'
  const item = button
    .closest('.rd')
    ?.querySelector<HTMLElement>('[' + attr + '="' + CSS.escape(row.id) + '"]')
  if (!item) return
  for (
    let details = item.closest('details');
    details;
    details = details.parentElement?.closest('details') ?? null
  ) {
    details.open = true
  }
  item.focus({ preventScroll: true })
  item.scrollIntoView({ block: 'center' })
}

function compact(summary: string) {
  const parts = summary.split(' · ')
  const revision = parts.pop()!
  return [...parts, revision.slice(0, 8)].join(' · ')
}

function same(a: EvidenceOption, b: EvidenceOption) {
  return a.kind === b.kind && a.id === b.id && a.summary === b.summary && a.review === b.review
}

export function useMoveEvidence(
  task: Task | undefined,
  attempt: string | undefined,
  to: Worker | undefined,
  disabled: boolean,
  type: 'editTask' | 'reassign',
) {
  // Edit stays mounted while changing owners. Never restore a previous
  // selection if the user changes back to the earlier recipient or attempt.
  const scope =
    task &&
    attempt &&
    to?.missionVersion &&
    JSON.stringify([task.id, task.assignmentVersion, attempt, to.id, to.missionVersion])
  const [selection, setSelection] = useState<{ scope: string; rows: EvidenceOption[] }>()
  if (selection && selection.scope !== scope) setSelection(undefined)
  const selected = selection && selection.scope === scope ? selection.rows : []
  const select = (rows: EvidenceOption[]) => setSelection(scope && rows.length ? { scope, rows } : undefined)
  const options = scope ? moveEvidenceOptions(task) : []
  const stale = selected.some((row) => !options.some((candidate) => same(candidate, row)))
  const clear = () => select([])

  const picker = stale ? (
    <div className="rd-stack rd-tight" role="alert">
      <p>Selected history changed. Clear it and review the available records again.</p>
      <button type="button" className="rd-link" disabled={disabled} onClick={clear}>
        Clear selected history
      </button>
    </div>
  ) : options.length ? (
    <details className="rd-deps rd-continuation rd-move-evidence">
      <summary>
        <History size={14} aria-hidden />
        Attach prior checks or revisions{selected.length > 0 && ' · ' + selected.length}
        <ChevronRight size={14} aria-hidden />
      </summary>
      <p className="rd-muted">
        Choose up to {evidenceLimit} records for the next attempt. Only the summaries in the preview will be
        sent. Local edits stay in their checkout.
      </p>
      <div className="rd-move-options" role="group" aria-label="Prior checks and revisions">
        {options.map((row) => {
          const picked = selected.some((candidate) => same(candidate, row))
          return (
            <div key={row.kind + ':' + row.id} className="rd-move-option">
              <label className="rd-check">
                <input
                  type="checkbox"
                  checked={picked}
                  disabled={disabled || (!picked && selected.length >= evidenceLimit)}
                  onChange={() =>
                    select(
                      picked ? selected.filter((candidate) => !same(candidate, row)) : [...selected, row],
                    )
                  }
                />
                <span title={row.summary}>{type === 'editTask' ? row.summary : compact(row.summary)}</span>
              </label>
              {type === 'reassign' && (
                <button
                  type="button"
                  className="rd-link"
                  aria-label={'Review ' + row.summary}
                  onClick={(event) => inspect(event.currentTarget, row)}
                >
                  {row.kind === 'check' ? 'View check' : 'View attempt'}
                  <ChevronRight size={13} aria-hidden />
                </button>
              )}
            </div>
          )
        })}
      </div>
    </details>
  ) : null

  return { picker, selected, clear, stale }
}
