import { useId, useState } from 'react'
import type { Project } from '../types'
import { usePanel } from '../details/context'
import { CheckObservations } from './Checks'
import { actionKey, type LinkedRetest } from './linkedRetests'
import { recordedRun } from './taskReceipt'
import './preview.css'

type Props = {
  p: Project
  links: LinkedRetest[]
  foreground?: boolean
  follow: (row: LinkedRetest) => void
}

const labels = {
  due: 'Retest due',
  pass: 'Passed',
  fail: 'Failed',
  unverified: 'Unverified',
  earlier: 'Earlier',
}

function reviewVerdict({ check: { result }, status }: LinkedRetest) {
  if (!result) return status === 'due' ? 'Manual retest due' : 'Not retested'
  if (status === 'pass' || status === 'fail') return 'Manual ' + status + ' · Matches the recorded attempt'
  const prior = 'Previous manual ' + result.status + ' · Unverified for this attempt'
  return status === 'due' ? 'Retest due · ' + prior : prior
}

export default function ReviewChecks({ p, links, foreground, follow }: Props) {
  const label = useId()
  const panel = usePanel()?.panel
  // Start with outstanding work. Preserve this exact ID across Back and
  // reorders, even if another check has the same label, address and viewport.
  const [selected, select] = useState(() => {
    if (panel?.kind === 'issue' && panel.task === links[0].check.taskId && panel.target) return panel.target
    const initial = links.find((row) => row.status === 'due') ?? links.find((row) => row.status === 'fail')
    return (initial ?? links[0]).check.id
  })
  if (foreground === false) return null
  const row = links.find(({ check }) => check.id === selected)
  const check = row?.check
  const run = check && recordedRun(p, check)
  const matches = row?.status === 'pass' || row?.status === 'fail'

  return (
    <div className="rd-stack rd-tight">
      {(links.length > 1 || !row) && (
        <label className="rd-field">
          Preview check
          <select value={check?.id ?? ''} onChange={(e) => select(e.target.value)}>
            {!row && (
              <option value="" disabled>
                Check no longer linked
              </option>
            )}
            {links.map(({ check, status }, index) => (
              <option key={check.id} value={check.id}>
                {index + 1}. {labels[status]} · {check.annotation.label} · {check.annotation.viewport.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {row && check && (
        <>
          <div className="rd-inline rd-wrap">
            <strong id={label} className="rd-fill">
              {check.annotation.label}
            </strong>
            <button
              key={actionKey(row)}
              type="button"
              className="rd-btn rd-mini"
              aria-describedby={label}
              onClick={() => follow(row)}
            >
              {row.status === 'due' ? 'Retest fix' : 'Open check'}
            </button>
          </div>
          <p className={check.result && row.status !== 'pass' ? 'rd-name rd-warn' : 'rd-name'}>
            {reviewVerdict(row)}
          </p>
          {row.target && !matches && (
            <p className="rd-muted">
              Current attempt · <bdi>{row.target.attempt}</bdi>
            </p>
          )}
          {run && (
            <p className="rd-muted">
              Recorded attempt · <bdi>{run.attempt}</bdi>
            </p>
          )}
          {!row.target && (
            <p className="rd-muted">
              {row.conflict || 'This review has no identifiable completed attempt.'} A retest will stay with
              the check only.
            </p>
          )}
          <CheckObservations key={check.id} p={p} check={check} expanded />
        </>
      )}
    </div>
  )
}
