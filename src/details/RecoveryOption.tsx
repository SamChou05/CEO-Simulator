import Recovery, { PreviousActivity } from '../recovery/Recovery'
import { by as byId } from '../model'
import type { Task, Message } from '../types'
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
  const { p, act, panel } = usePanel()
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
  return (
    <>
      <Recovery
        key={review?.id}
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
