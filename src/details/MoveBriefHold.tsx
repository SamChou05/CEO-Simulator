import { useState } from 'react'
import { identifier } from '../../server/attempt-evidence.mjs'
import { moveBriefWaitReason, pendingResultBrief } from '../../server/move-brief-gate.mjs'
import { briefReceipt } from '../../server/project-brief.mjs'
import { unique } from '../records'
import type { DecisionRef, ResultBrief, Task, Worker } from '../types'
import { BriefVersion, validReceipt } from './BriefReceipt'
import { decisionById, textAt } from './decisionHistory'
import { GuidanceGroup, type GuidanceItem } from './GuidanceGroup'
import { moveEndpoint } from './moveEndpoint'
import { changeSummary, SharedContext } from './MoveBrief'
import { compareBrief } from './MoveBriefAudit'
import { usePanel } from './context'

type Confirmation = GuidanceItem & {
  brief: ReturnType<typeof briefReceipt>
}

type Difference = NonNullable<ReturnType<typeof compareBrief>>

// Show earlier text only for changed or removed entries, from the exact
// version the developer last reviewed. Never use a nearby revision.
function PreviousGuidance({ diff }: { diff: Difference }) {
  const { p } = usePanel()
  const prior = diff.changes.filter(({ prior }) => prior)
  if (!prior.length && diff.before === diff.after) return null
  return (
    <details>
      <summary>Compare with previous guidance</summary>
      {diff.before !== diff.after && (
        <>
          <strong>Previously reviewed · Brief v{diff.before}</strong>
          <BriefVersion p={p} revision={diff.before} />
        </>
      )}
      {prior.map(({ id, prior, next }) => (
        <div key={id}>
          <span className="rd-muted">
            {next ? 'Replaced by v' + next : 'No longer in recent decisions'} · Previously v{prior}
          </span>
          <p className="rd-copy" dir="auto">
            {textAt(decisionById(p.notes, id), prior) || 'Previous decision unavailable'}
          </p>
        </div>
      ))}
    </details>
  )
}

function Review({
  task,
  request,
  required,
  diff,
}: {
  task: Task
  request: Confirmation
  required: DecisionRef[]
  diff: Difference
}) {
  const { run, busy } = usePanel()
  const [open, setOpen] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  async function confirm(additional: GuidanceItem[]) {
    if (!open || busy || submitted) return
    setSubmitted(true)
    const { brief, ...first } = request
    const ok = additional.length
      ? await run('confirmMoveBriefs', { brief, items: [first, ...additional] })
      : await run('confirmMoveBrief', request)
    if (!ok) {
      setSubmitted(false)
      if (!additional.length) setOpen(false)
    }
  }
  return (
    <details open={open}>
      <summary
        onClick={(event) => {
          event.preventDefault()
          setOpen(!open)
        }}
      >
        Review shared guidance
      </summary>
      {open && (
        <>
          <section className="rd-stack rd-tight" aria-label="Current shared guidance" tabIndex={0}>
            <PreviousGuidance diff={diff} />
            <SharedContext required={required} receipt={request.brief} />
          </section>
          <GuidanceGroup task={task} disabled={busy || submitted} confirm={confirm} />
          {submitted && !busy && <p role="status">Guidance confirmed. Waiting for the updated task.</p>}
        </>
      )}
    </details>
  )
}

export function MoveBriefHold({
  task,
  owner,
  interactive = true,
}: {
  task: Task
  owner: Worker
  interactive?: boolean
}) {
  const { p, foreground, snapshot } = usePanel()
  const result = task.resultBrief !== undefined
  const note = task.moveNote
  if (!result && !note?.holdForBrief) return null
  const guard: ResultBrief | undefined = result ? pendingResultBrief(task) : undefined
  const record = result ? guard : note
  const saved = record?.confirmedBrief ?? (result ? guard?.atReview : note?.atMove)
  const unavailable = (
    <p className="rd-warn" role="status">
      Shared guidance unavailable. Check the latest task and recipient.
    </p>
  )
  if (
    foreground === false ||
    p.activityStale ||
    p.storageHold ||
    !p.brief ||
    typeof p.brief !== 'object' ||
    Array.isArray(p.brief) ||
    !Array.isArray(p.notes) ||
    p.notes.some((n) => !n) ||
    !identifier(owner.id) ||
    !identifier(task.id) ||
    !record ||
    (!result && (!identifier(note?.attempt) || note?.previewMatched !== true)) ||
    !validReceipt(saved) ||
    (guard &&
      (!compareBrief(guard.atReview, saved) ||
        task.handoff?.source?.project === p.id ||
        owner.threadAccountMismatch)) ||
    unique(p.tasks, task.id) !== task ||
    owner.archived ||
    owner.id !== record.worker ||
    task.worker !== owner.id
  )
    return unavailable

  const destination = moveEndpoint(p, snapshot, owner)
  const recipient = <bdi>{destination.agent}</bdi>
  const reason = moveBriefWaitReason(p, task)
  if (guard && (!interactive || !['waiting', 'queued'].includes(task.status)) && reason)
    return <p className="rd-warn">{reason}</p>
  if (!reason || !['waiting', 'queued'].includes(task.status))
    return (
      <p>
        Relay will pause {recipient}’s next attempt on this task if the shared brief or recent decisions
        change.
        {record.confirmedBrief ? (
          <> Guidance confirmed · Brief v{saved.revision}.</>
        ) : (
          guard && <> At handoff · Brief v{saved.revision}.</>
        )}
      </p>
    )

  const brief = briefReceipt(p)
  const diff = compareBrief(saved, brief)
  if (
    owner.run?.task === task.id ||
    !diff?.changed ||
    !task.assignmentVersion ||
    !owner.missionVersion ||
    [p.brief.goals, p.brief.constraints, p.brief.conventions].some(
      (v) => v !== undefined && typeof v !== 'string',
    )
  )
    return unavailable
  const request = {
    task: task.id,
    worker: owner.id,
    expectedAssignmentVersion: task.assignmentVersion,
    expectedOwner: owner.missionVersion,
    brief,
  }
  return (
    <div className="rd-move-brief">
      <p role="status" className="rd-warn">
        {reason}
      </p>
      <p>
        For {recipient} · <bdi>{destination.account}</bdi>
        {destination.status && <span className="rd-warn"> · {destination.status}</span>}
        <br />
        {changeSummary(saved, brief)}
      </p>
      {owner.cwd && owner.cwd !== p.cwd && (
        <p className="rd-muted rd-wrap">
          Receiving checkout · <bdi>{owner.cwd}</bdi>
        </p>
      )}
      {/* A different receipt, assignment or recipient must be opened again. */}
      <Review
        key={JSON.stringify([p.id, request, saved])}
        task={task}
        request={request}
        diff={diff}
        required={task.decisionRefs ?? []}
      />
    </div>
  )
}
