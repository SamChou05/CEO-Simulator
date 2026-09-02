import { sent } from './delivery.mjs'
import { terminal, waiting } from './scheduling.mjs'

// Record who was needed at the transition. The log must not change when
// a question is answered, a child finishes or its owner is renamed.
export function waitActivity(p, task) {
  const parts = []
  const name = (id) => p.workers.find((w) => w.id === id)?.name
  const questions = waiting(p, task.worker).filter((m) => m.task === task.id)
  const recipient = questions.length === 1 && name(questions[0].to)
  if (questions.length)
    parts.push(
      recipient
        ? 'a reply from ' + recipient
        : questions.length === 1
          ? 'a reply'
          : questions.length + ' replies',
    )

  const children = p.tasks.filter((t) => t.parent === task.id && !terminal(t))
  const owner = children.length === 1 && name(children[0].worker)
  if (children.length)
    parts.push(
      owner ? 'a report from ' + owner : children.length === 1 ? 'a subtask' : children.length + ' subtasks',
    )
  if (parts.length) return 'Waiting for ' + parts.join(' and ')

  // A reply or the last child report can beat the end of the asking turn.
  // Scheduling may still be held by a paused queue or a usage limit.
  if (sent(p, task.worker).some((m) => m.resume === task.id)) return 'Reply queued for this assignment'
  return 'Delegated results ready for review'
}
