import { resumeDeliveryMatches, resumeMatches } from '../../server/accounts/routing.mjs'
import { useState } from 'react'
import { moveOutcomes, resumeOutcomes } from '../../server/move-outcomes.mjs'
import type { useMoveEvidence } from './MoveEvidence'
import { loginChange } from '../work/loginChange.mjs'
import { turnAccount } from '../work/threadAccount'
import { turnAccounts } from '../TurnSettings'
import { unique } from '../records'
import type { Attempt, Issue, Project, Snapshot, Task, Worker } from '../types'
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
  const { p } = usePanel()
  const current = to && moveOutcomes(p, task, to.id, to.missionVersion, type, evidence.selected)
  return useOutcomeReview(task, current, 'move', !!to?.missionVersion, evidence.stale)
}

function resumeHold(p: Project, snapshot?: Snapshot, task?: Task, delivery?: Issue) {
  if (p.demo || !(delivery || (task && ['interrupted', 'failed'].includes(task.status)))) return
  const owner = unique(p.workers, task?.worker ?? delivery?.worker)
  if (!owner || (delivery && !resumeDeliveryMatches(owner, delivery, p.messages)))
    return 'The original recipient changed. Review the latest record.'
  if (owner.provider === 'claude')
    return 'Review the prior work and create a new text assignment. This attempt cannot resume.'

  const profile = snapshot && turnAccount(owner, turnAccounts(snapshot)).profile
  if (profile?.accountChanged)
    return (
      loginChange.label +
      '. Restore the original Codex account in Settings → Connection before resuming. Check the previous turn for a result first.'
    )
  if (owner.threadAccountMismatch || (snapshot && !profile) || !resumeMatches(owner, task?.attempts?.at(-1)))
    return 'Restore the original Codex account before resuming. Check the previous turn for a result first.'
}

export function useResumeOutcomes(task?: Task, delivery?: Issue) {
  const { p, snapshot } = usePanel()
  const current = task && resumeOutcomes(p, task)
  const hold = resumeHold(p, snapshot, task, delivery)
  const ready = !!current && !!task?.attempts?.at(-1)?.id && unique(p.tasks, task.id) === task
  const review = useOutcomeReview(task, current, 'resume', ready, !!hold)
  if (!hold) return review
  return {
    ...review,
    blocked: true,
    panel: (
      <>
        <p className="rd-box rd-warn" role="status">
          {hold}
        </p>
        {review.panel}
      </>
    ),
  }
}

function useOutcomeReview(
  task: Task | undefined,
  current: { rows: Row[]; review: string } | undefined,
  action: 'move' | 'resume',
  verified: boolean,
  stale = false,
) {
  const { p, busy } = usePanel()
  const [checked, setChecked] = useState<string>()
  const ready = verified && !!task?.assignmentVersion && !p.activityStale && !p.storageHold
  // An edit or a new attempt can leave the same earlier actions unresolved.
  const binding =
    ready && !stale && current
      ? JSON.stringify([task.assignmentVersion, task.attempts?.at(-1)?.id, current.review])
      : undefined
  if (checked && checked !== binding) setChecked(undefined)
  if (!current || !task) return { blocked: false }
  const blocked = !binding || checked !== binding
  const panel = (
    <section
      className="rd-box rd-callout"
      aria-label="Unconfirmed actions"
      style={action === 'resume' ? { flexBasis: '100%', minWidth: 0 } : undefined}
    >
      <strong>Unconfirmed actions</strong>
      <p>
        Relay has no final outcome for these actions. Check the original thread, checkout and any external
        changes before{' '}
        {action === 'resume'
          ? 'resuming. A retry could repeat work already done.'
          : 'moving. Permissions won’t transfer.'}
      </p>
      {current.rows.map((row: Row) => (
        <Observation key={row.action.event ?? row.action.approval} p={p} task={task} row={row} />
      ))}
      {ready ? (
        <label className="rd-check">
          <input
            type="checkbox"
            key={binding}
            disabled={busy || stale}
            checked={!blocked}
            onChange={(event) => setChecked(event.target.checked ? binding : undefined)}
          />
          I’ve checked these actions and it’s safe to {action} this task.
        </label>
      ) : (
        <p role="status">Refresh the assignment before reviewing these actions.</p>
      )}
    </section>
  )
  return { blocked, panel, fields: !blocked ? { reviewedOutcomes: current.review } : undefined }
}
