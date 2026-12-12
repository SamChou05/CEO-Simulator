import { blockedByQuestion } from './delivery.mjs'
import { cancelledPrerequisite, delegatedWait, overlapOwner } from './delegation-scope.mjs'
import { task } from './scheduling.mjs'
import { nameOf, short } from './turn-context.mjs'

// Both dispatch and Usage start from nextDelivery's selection. An answer
// resumes its assignment even when another one is first in the task queue.
// An ordinary delivery owns no assignment files. Demo receipts run inline.
export function queueHead(p, w, message) {
  const delivery = p.demo ? undefined : message
  const t = delivery
    ? delivery.resume && task(p, delivery.resume)
    : p.tasks.find((x) => x.worker === w.id && x.status === 'queued')
  if (!delivery && (!t || blockedByQuestion(p, t))) return
  if (t?.files && delegatedWait(p, w, t)) return
  return { task: t, delivery }
}

// Dispatch alone opens new issues. A budget snapshot only rechecks an
// existing denial, including while offline or the project is paused.
export function dispatchHead(p, w, message, connected) {
  // Check the original selection, even if a demo just received it inline.
  if (!message) {
    const stuck = p.tasks.find((x) => x.worker === w.id && cancelledPrerequisite(x, (key) => task(p, key)))
    if (stuck) {
      const cancelled = stuck.deps
        .map((k) => task(p, k))
        .filter((d) => d.status === 'cancelled' && d.parent !== stuck.id)
      return {
        task: stuck,
        issue: {
          kind: 'dependency',
          title: 'A prerequisite was cancelled',
          reason:
            '“' +
            short(stuck.title) +
            '” requires ' +
            cancelled.map((x) => '“' + short(x.title) + '”').join(', ') +
            '. Edit the task to replace the dependency, proceed without it, or cancel this assignment.',
        },
      }
    }
  }
  if (!p.demo && !connected) return
  const head = queueHead(p, w, message)
  const t = head?.task
  if (!t?.files) return head
  const other = overlapOwner(p, w, t)
  if (!other) return head
  // Verification reserves the scope even before the other turn starts.
  if (other.status === 'waiting') return
  const name = nameOf(p, other.worker)
  return {
    task: t,
    issue: {
      kind: 'overlap',
      title: 'Overlapping file ownership',
      reason: name + ' is working on ' + other.files + '. This task targets ' + t.files + '.',
      other: other.id,
      recommendation: 'Wait for ' + name + ' to finish.',
    },
  }
}
