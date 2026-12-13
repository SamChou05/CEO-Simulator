import { ChevronRight } from 'lucide-react'
import Recovery, { PreviousActivity } from '../recovery/Recovery'
import { by as byId } from '../model'
import type { Task, Message, Issue } from '../types'
import { usePanel } from './context'
import { holdsQuestion } from './StopReview'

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
  const { p, act, panel, busy, foreground } = usePanel()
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
  return (
    <>
      <Recovery
        key={
          original
            ? JSON.stringify([p.id, issue?.id, owner?.accountId, attempt.accountId, original])
            : review?.id
        }
        original={original}
        locked={busy}
        act={act}
        onHold={stop ? onHold : undefined}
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
