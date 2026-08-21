import { useState } from 'react'
import type { Issue, Project } from '../types'
import { CheckObservations } from './Checks'
import type { ReproCheck } from './repro'
import { resolveRetest, taskReceiptState, recordedRun, type TaskReceipt } from './taskReceipt'
import './preview.css'

type Props = {
  p: Project
  issue: Issue
  checks: ReproCheck[]
  foreground?: boolean
  stale: () => boolean
  temporary: boolean
  follow: (check: ReproCheck, target: TaskReceipt | null) => void
}

export default function ReviewChecks({ p, issue, checks, foreground, stale, temporary, follow }: Props) {
  // Retain the selected ID across Back. Do not switch to a different check
  // on a reorder, even if it has the same label, address and viewport.
  const [selected, select] = useState(checks[0]?.id)
  if (foreground === false) return null
  if (stale())
    return <p role="status">Preview checks changed. Reopen this review to inspect the latest evidence.</p>
  const check = checks.find((row) => row.id === selected)
  const { receipt: candidate, conflict } = (check && resolveRetest(p, check)) ?? {}
  const target =
    candidate?.review && candidate.review.id === issue.id && candidate.review.at === issue.at
      ? candidate
      : null
  const run = check && recordedRun(p, check)
  const matches = target && check && taskReceiptState(p, check, run) === 'current'

  return (
    <div className="rd-stack rd-tight">
      {(checks.length > 1 || !check) && (
        <label className="rd-field">
          Preview check
          <select value={check?.id ?? ''} onChange={(e) => select(e.target.value)}>
            {!check && (
              <option value="" disabled>
                Check no longer linked
              </option>
            )}
            {checks.map((row, index) => (
              <option key={row.id} value={row.id}>
                {index + 1}. {row.annotation.label} · {row.annotation.viewport.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {check && (
        <>
          <div className="rd-inline rd-wrap">
            <strong className="rd-fill">{check.annotation.label}</strong>
            <button type="button" className="rd-btn rd-mini" onClick={() => follow(check, target)}>
              Open check
            </button>
          </div>
          <p className={check.result && !matches ? 'rd-name rd-warn' : 'rd-name'}>
            {check.result ? (matches ? 'Manual ' : 'Previous manual ') + check.result.status : 'Not retested'}
            {check.result && (matches ? ' · Matches the recorded attempt' : ' · Unverified for this attempt')}
          </p>
          {run && (
            <p className="rd-muted">
              Recorded attempt · <bdi>{run.attempt}</bdi>
            </p>
          )}
          {!target && (
            <p className="rd-muted">
              {conflict || 'This review has no identifiable completed attempt.'} A retest will stay with the
              check only.
            </p>
          )}
          {temporary && <p role="status">These checks are in memory only.</p>}
          <CheckObservations key={check.id} p={p} check={check} expanded />
        </>
      )}
    </div>
  )
}
