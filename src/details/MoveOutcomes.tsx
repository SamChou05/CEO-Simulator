import { useState } from 'react'
import { moveOutcomes } from '../../server/move-outcomes.mjs'
import type { useMoveEvidence } from './MoveEvidence'
import { unique } from '../records'
import type { Attempt, Project, Task, Worker } from '../types'
import { usePanel } from './context'

type Row = {
  index: number
  attempt: Attempt
  action: { kind: 'command' | 'file'; at: number; event?: string; approval?: string }
}

// The original start or permission request can be inspected in place. A
// finished command's detail contains output and is never a substitute.
function Observation({ p, task, row }: { p: Project; task: Task; row: Row }) {
  const { index, attempt, action } = row
  const command = action.kind === 'command'
  const event = unique(p.events, action.event)
  const issue = unique(p.issues, action.approval)
  const original =
    event?.kind === action.kind &&
    event.worker === attempt.worker &&
    event.text === (command ? 'Running command' : 'Editing files') &&
    event.detail
  const permission =
    issue?.kind === 'permission' &&
    issue.task === task.id &&
    issue.worker === attempt.worker &&
    issue.closed === 'Allow once' &&
    issue.reason
  const detail = original || permission
  const source = attempt.worker !== task.worker && unique(p.workers, attempt.worker)
  const label = (
    <>
      Attempt {index + 1}
      {source && (
        <>
          {' '}
          · <bdi>{source.name}</bdi>
        </>
      )}{' '}
      · {command ? 'Command' : 'File change'} {action.event ? 'started' : 'allowed once'} ·{' '}
      {new Date(action.at).toLocaleTimeString()}
    </>
  )
  if (!detail || typeof detail !== 'string') return <div>{label} · Details unavailable</div>
  return (
    <details>
      <summary style={{ cursor: 'pointer' }}>{label}</summary>
      <div
        className="rd-copy"
        tabIndex={0}
        style={{ maxHeight: '26dvh', overflow: 'auto', overflowWrap: 'anywhere' }}
      >
        {detail}
      </div>
    </details>
  )
}

export function useMoveOutcomes(
  task: Task | undefined,
  to: Worker | undefined,
  type: 'editTask' | 'reassign',
  evidence: ReturnType<typeof useMoveEvidence>,
) {
  const { p, busy } = usePanel()
  const [checked, setChecked] = useState<string>()
  const current = to && moveOutcomes(p, task, to.id, to.missionVersion, type, evidence.selected)
  const ready = !!to?.missionVersion && !!task?.assignmentVersion && !p.activityStale && !p.storageHold
  const review = ready && !evidence.stale ? current?.review : undefined
  if (checked && checked !== review) setChecked(undefined)
  if (!current || !task) return { blocked: false }
  const blocked = !review || checked !== review
  const panel = (
    <section className="rd-box rd-callout" aria-label="Unconfirmed actions">
      <strong>Unconfirmed actions</strong>
      <p>
        Relay has no final outcome for these actions. Check the original thread, checkout and any external
        changes before moving. Permissions won’t transfer.
      </p>
      {current.rows.map((row: Row) => (
        <Observation key={row.action.event ?? row.action.approval} p={p} task={task} row={row} />
      ))}
      {ready ? (
        <label className="rd-check">
          <input
            type="checkbox"
            disabled={busy || evidence.stale}
            checked={!blocked}
            onChange={(event) => setChecked(event.target.checked ? review : undefined)}
          />
          I’ve checked these actions and it’s safe to move this task.
        </label>
      ) : (
        <p role="status">Refresh the assignment before reviewing these actions.</p>
      )}
    </section>
  )
  return { blocked, panel, fields: !blocked ? { reviewedOutcomes: current.review } : undefined }
}
