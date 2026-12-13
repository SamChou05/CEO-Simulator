import { ChevronRight } from 'lucide-react'
import Recovery, { PreviousActivity } from '../recovery/Recovery'
import { by as byId } from '../model'
import { submissionScope } from '../../server/recovery/submission.mjs'
import { attemptReceipts } from '../deferredAttachments'
import { unique } from '../records'
import { turnAccounts } from '../TurnSettings'
import { turnAccount } from '../work/threadAccount'
import type { Attempt, Task, Message, Issue, Worker } from '../types'
import { usePanel, type Scope } from './context'
import { holdsQuestion } from './StopReview'

// Only a saved dispatch reservation can distinguish a lost turn/start
// acknowledgement from a failure before submission. Never guess from chat.
function submissionKey(
  { p, panel, snapshot, foreground }: Scope,
  task: Task,
  owner: Worker,
  attempt: Attempt,
) {
  const binding = attempt.recovery
  if (
    !binding ||
    attempt.turn !== undefined ||
    !snapshot ||
    snapshot.online === false ||
    foreground === false ||
    p.activityStale ||
    p.storageHold ||
    unique(snapshot.projects, p.id) !== p ||
    unique(p.tasks, task.id) !== task
  )
    return
  const submission = submissionScope(p, task, owner, attempt, task.assignmentVersion)
  if (!submission) return
  const { hold, source } = submission
  if (panel.kind !== 'task' && (panel.kind !== 'issue' || hold.id !== panel.id)) return
  const accounts = turnAccounts(snapshot)
  const endpoints = source ? [owner, source.worker] : [owner]
  for (const endpoint of endpoints) {
    const { provider, profile } = turnAccount(endpoint, accounts)
    if (
      provider !== 'codex' ||
      !profile?.online ||
      !profile.signedIn ||
      profile.accountChanged ||
      profile.loginReview ||
      unique(p.workers, endpoint.id) !== endpoint ||
      snapshot.projects.some((project) =>
        project.workers.some((w) => w !== endpoint && w.codex === endpoint.codex),
      )
    )
      return
  }
  if (
    p.workers.some((w) => w.run?.task === task.id || w.run?.key === attempt.id) ||
    p.messages.some((m) => m.attempt === attempt.id) ||
    attemptReceipts(p).run(attempt.id)?.attempt !== attempt
  )
    return

  // Remount on a changed binding, including while the read is in flight.
  return JSON.stringify([
    p.id,
    task.id,
    binding.version,
    hold.id,
    hold.at,
    binding.moveSubmission,
    endpoints.map((w) => [w.id, w.codex, w.accountId, w.profileRevision, w.missionVersion]),
    attempt.cwd,
    attempt.id,
    attempt.status,
    attempt.startedAt,
    attempt.endedAt,
  ])
}

export function RecoveryOption({
  task,
  message,
  onHold,
  held,
}: {
  task?: Task
  message?: Message
  onHold?: (hold: boolean) => void
  held?: boolean
}) {
  const scope = usePanel()
  const { p, act, panel, busy, foreground } = scope
  if (p.demo) return null
  // A message can reference the sender's task. Its recipient's turn has
  // a separate recovery and must never inherit the sender's stop evidence.
  const review = p.issues.find((i) => {
    if (!i.stop || i.closed) return false
    if (panel.kind === 'issue') return i.id === panel.id
    if (task) return i.task === task.id && i.worker === task.worker
    return message && !i.task && i.message === message.id && i.worker === message.to
  })
  const stop = review?.stop
  const direct = panel.kind === 'task'
  const unavailable = stop?.active ? <PreviousActivity unavailable direct={direct} onHold={onHold} /> : null
  const attempt = (task || message)?.attempts?.at(-1)
  if (!attempt || !['failed', 'interrupted'].includes(attempt.status)) return unavailable
  if (task && (task.worker !== attempt.worker || !['failed', 'interrupted'].includes(task.status)))
    return unavailable
  if (message && (message.to !== attempt.worker || message.dismissed || message.attempt !== attempt.id))
    return unavailable
  const owner = byId(p, attempt.worker)
  if (!owner || owner.archived || owner.run || attempt.cwd !== (owner.cwd || p.cwd)) return unavailable
  // Newer stop records also bind the original attempt. Never present an
  // unrelated turn as the way to verify that stop.
  if (
    (review && review.worker !== owner.id) ||
    (stop && 'attempt' in stop && stop.attempt !== attempt.id) ||
    (stop && 'turn' in stop && stop.turn !== attempt.turn) ||
    (stop && 'thread' in stop && stop.thread !== owner.codex)
  )
    return unavailable
  // Never turn a delivery, stop, or unrelated interruption into a way
  // to apply an answer to the sender's assignment.
  const interruptions =
    task && p.issues.filter((i) => !i.closed && i.kind === 'interrupted' && i.task === task.id)
  const issue = interruptions?.length === 1 ? interruptions[0] : undefined
  const original =
    task &&
    task.status === 'interrupted' &&
    !task.planOnly &&
    task.assignmentVersion &&
    attempt.status === 'interrupted' &&
    attempt.turn &&
    owner.codex &&
    !stop &&
    issue?.worker === owner.id &&
    !issue.stop &&
    !issue.message &&
    (direct || (panel.kind === 'issue' && panel.id === issue.id)) &&
    foreground !== false
      ? {
          target: {
            task: task.id,
            worker: owner.id,
            attempt: attempt.id,
            turn: attempt.turn,
            expectedAssignmentVersion: task.assignmentVersion,
          },
          thread: owner.codex,
          name: owner.name,
          title: task.title,
          cwd: attempt.cwd,
        }
      : undefined
  const submission =
    task && !message && !stop && !attempt.turn ? submissionKey(scope, task, owner, attempt) : undefined
  const openConversation = () => {
    const origin = unique(owner.chat, attempt.id)
    scope.open({
      kind: 'thread',
      id: owner.id,
      ...(origin?.role === 'user' && { source: attempt.id }),
    })
  }
  return (
    <>
      <Recovery
        key={
          original
            ? JSON.stringify([p.id, issue?.id, owner?.accountId, attempt.accountId, original])
            : review?.id
        }
        submissionKey={submission}
        openConversation={submission ? openConversation : undefined}
        original={original}
        locked={busy}
        act={act}
        onHold={stop || !attempt.turn ? onHold : undefined}
        direct={direct}
        stop={stop}
        attempt={attempt}
        worker={owner.id}
        task={task?.id}
        message={message?.id}
      />
      {review && stop && direct && !held && (
        <p className="rd-muted">
          Resume can {p.messages.some((m) => holdsQuestion(p, review, m)) && 'release held questions and '}
          start queued work.
          {!stop.active && ' Verify the turn has stopped first.'}
        </p>
      )}
    </>
  )
}

export function RecoveredReview({ issue }: { issue: Issue }) {
  const { p, open } = usePanel()
  const reviews = p.issues.filter((v) => v.id === issue.recoveredReview)
  const review = reviews[0]
  if (
    reviews.length !== 1 ||
    review.kind !== 'review' ||
    !issue.task ||
    review.task !== issue.task ||
    review.worker !== issue.worker
  )
    return <p className="rd-muted">The original result review is unavailable.</p>
  return (
    <button type="button" className="rd-btn" onClick={() => open({ kind: 'issue', id: review.id })}>
      Open result review <ChevronRight size={14} />
    </button>
  )
}
