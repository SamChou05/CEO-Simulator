import { useState } from 'react'
import { groupReviewSources, maxGuidanceGroup as maximum } from '../../server/guidance-group.mjs'
import { hasBriefGuard, sameGuidance } from '../../server/move-brief-gate.mjs'
import { displayId, unique } from '../records'
import type { Task, Worker } from '../types'
import { usePanel } from './context'
import { moveEndpoint } from './moveEndpoint'

export type GuidanceItem = {
  task: string
  worker: string
  expectedAssignmentVersion: string
  expectedOwner: string
}

// Mounted only inside an open review. Keep the exact checked versions rather
// than rebuilding a submission from whichever rows still happen to match.
export function GuidanceGroup({
  task,
  disabled,
  confirm,
}: {
  task: Task
  disabled: boolean
  confirm: (additional: GuidanceItem[]) => void
}) {
  const { p, snapshot } = usePanel()
  const [expanded, setExpanded] = useState(false)
  const [selected, setSelected] = useState<GuidanceItem[]>([])
  const priorFor = groupReviewSources(p)
  const source = priorFor(task)
  const count = 1 + selected.length
  const hiddenSelection = !expanded && selected.length > 0
  const choices: { item: GuidanceItem; other: Task; owner: Worker }[] = []
  if (source) {
    for (const other of p.tasks) {
      if (other === task || !other.assignmentVersion || !hasBriefGuard(other)) continue
      if (!sameGuidance(source, priorFor(other))) continue
      const owner = unique(p.workers, other.worker)
      if (!owner?.missionVersion) continue
      const item = {
        task: other.id,
        worker: owner.id,
        expectedAssignmentVersion: other.assignmentVersion,
        expectedOwner: owner.missionVersion,
      }
      choices.push({ item, other, owner })
      if (!expanded && !selected.length) break
    }
  }

  const identify = displayId([task.id, ...choices.map(({ other }) => other.id)])
  const stale = selected.some(
    (prior) =>
      !choices.some(
        ({ item }) =>
          item.task === prior.task &&
          item.worker === prior.worker &&
          item.expectedAssignmentVersion === prior.expectedAssignmentVersion &&
          item.expectedOwner === prior.expectedOwner,
      ),
  )
  if (stale)
    return (
      <div>
        <p role="alert" className="rd-warn">
          A selected task or recipient changed. Clear the selection and review again.
        </p>
        <button type="button" className="rd-btn" disabled={disabled} onClick={() => setSelected([])}>
          Clear selection
        </button>
      </div>
    )

  return (
    <>
      {choices.length > 0 && (
        <details className="rd-guidance-group" open={expanded}>
          <summary
            onClick={(event) => {
              event.preventDefault()
              setExpanded(!expanded)
            }}
          >
            Review together
          </summary>
          {expanded && (
            <>
              <p>
                Included · <bdi>{task.title}</bdi> · <bdi title={task.id}>#{identify(task.id)}</bdi>
              </p>
              <p className="rd-muted">Select up to {maximum - 1} more tasks waiting on this same change.</p>
              <div className="rd-choices" role="group" aria-label="Additional tasks">
                {choices.map(({ item, other, owner }) => {
                  const checked = selected.some((row) => row.task === item.task)
                  const endpoint = moveEndpoint(p, snapshot, owner)
                  return (
                    <label key={item.task} className="rd-check">
                      <input
                        type="checkbox"
                        disabled={disabled || (!checked && count >= maximum)}
                        checked={checked}
                        onChange={() =>
                          setSelected(
                            checked ? selected.filter((row) => row.task !== item.task) : [...selected, item],
                          )
                        }
                      />
                      <span className="rd-fill">
                        <strong>
                          <bdi>{other.title}</bdi>
                        </strong>{' '}
                        · <bdi title={other.id}>#{identify(other.id)}</bdi>
                        <br />
                        <bdi>{endpoint.agent}</bdi> · <bdi>{endpoint.account}</bdi>
                        {endpoint.status && <span className="rd-warn"> · {endpoint.status}</span>}
                        <br />
                        <span className="rd-muted">
                          <bdi>{endpoint.branch}</bdi> · <bdi>{endpoint.cwd || 'Checkout unknown'}</bdi>
                          {other.files && (
                            <>
                              <br />
                              Files · <bdi>{other.files}</bdi>
                            </>
                          )}
                        </span>
                      </span>
                    </label>
                  )
                })}
              </div>
            </>
          )}
        </details>
      )}
      <p className="rd-muted">
        {hiddenSelection
          ? 'Expand Review together to check the selected tasks before confirming.'
          : selected.length
            ? `${count} tasks selected. Confirming may start work on any of them. Pauses, checks and prerequisites still apply.`
            : 'Confirming may start work. Required decisions and other prerequisites still apply.'}
      </p>
      <button
        type="button"
        className="rd-btn"
        disabled={disabled || hiddenSelection}
        onClick={() => confirm(selected)}
      >
        {selected.length ? `Confirm guidance for ${count} tasks` : 'Confirm current guidance'}
      </button>
    </>
  )
}
