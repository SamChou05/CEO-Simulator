import { sent } from './delivery.mjs'
import { terminal, waiting } from './scheduling.mjs'

// Record who was needed at the transition. The log must not change when
// a question is answered, a child finishes or its owner is renamed.
export function waitActivity(p, task) {
  const name = (id) => p.workers.find((w) => w.id === id)?.name
  const questions = waiting(p, task.worker).filter((m) => m.task === task.id)
  if (questions.length > 1) return 'Waiting for ' + questions.length + ' replies'
  if (questions.length) {
    const recipient = name(questions[0].to)
    return recipient ? 'Waiting for a reply from ' + recipient : 'Waiting for a reply'
  }

  // A reply can arrive before this turn ends. An unlinked child may still
  // be working when the lead resumes to read the answer.
  if (sent(p, task.worker).some((m) => m.resume === task.id)) return 'Reply queued for this assignment'
  const children = p.tasks.filter((t) => t.parent === task.id && task.deps.includes(t.id) && !terminal(t))
  if (children.length > 1) return 'Waiting for ' + children.length + ' subtasks'
  if (children.length) {
    const owner = name(children[0].worker)
    return owner ? 'Waiting for a report from ' + owner : 'Waiting for a subtask'
  }
  return 'Delegated results ready for review'
}
