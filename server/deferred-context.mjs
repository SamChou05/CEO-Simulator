import { messageAuthor, checkout, locationOf, sameCheckout } from './worker-location.mjs'
import { identifier } from './attempt-evidence.mjs'
import { deferredQueue } from './deferred-messages.mjs'
import { handoffClaim } from './handoff-evidence.mjs'

/** @typedef {import('../src/types').Project} Project */
/** @typedef {import('../src/types').Task} Task */
/** @typedef {import('../src/types').Message} Message */
/** @typedef {{ id: string, kind: string, from: string, text: string, files?: string,
 * remaining?: string, createdByUser?: true, separateCheckout?: string }} DeferredContext */

/** @param {Project} project @param {Message[]} messages @returns {DeferredContext[]} */
export function deferredPayload(project, messages) {
  return messages.map((message) => {
    const { id, kind, to, text, files, remaining } = message
    const { name, worker: sender } = messageAuthor(project, message)
    const separate = sender && !sameCheckout(project, sender, to)
    return {
      id,
      kind,
      from: name,
      ...(sender && message.createdByUser === true && { createdByUser: true }),
      text,
      ...(files !== undefined && { files }),
      ...(remaining !== undefined && { remaining }),
      ...(separate && { separateCheckout: locationOf(project, sender) }),
    }
  })
}

function unique(rows, id) {
  if (!identifier(id)) return
  const matches = rows.filter((row) => row.id === id)
  if (matches.length === 1) return matches[0]
}

const text = (value) => typeof value === 'string' && !!value.trim()

// Use identical identity, size and handoff reservation checks for the two
// previews. Only an existing assignment can claim a reserved handoff.
/** @param {Project} project @param {import('../src/types').Worker} target @param {Task} [task] @returns {Message[] | null} */
export function reviewedQueue(project, target, task) {
  try {
    const queue = deferredQueue(project, target.id, task)
    const pending = [...queue.ready, ...queue.held]
    if (queue.unidentified.length || pending.length > queue.maxItems || queue.bytes > queue.maxBytes)
      return null
    for (const m of pending) {
      if (
        (m.attempt != null && !identifier(m.attempt)) ||
        (m.failed != null && typeof m.failed !== 'boolean')
      )
        return null
      if (m.failed || m.attempt) continue
      if (
        m.defer !== true ||
        !['message', 'handoff'].includes(m.kind) ||
        m.replyTo != null ||
        m.actedAt != null ||
        !text(m.text)
      )
        return null
      // Dispatch can retain a finding without attribution. A review must
      // still verify every sender before it can represent the queue.
      const { worker: sender, human } = messageAuthor(project, m)
      if (!human) {
        if (!sender || sender === target) return null
        if (!text(checkout(project, sender)) || !text(checkout(project, target))) return null
        if (
          checkout(project, sender) !== checkout(project, target) &&
          !text(sender.cwd ? sender.branch : project.branch)
        )
          return null
      }
      const claim = handoffClaim(project, m)
      if (
        claim.ambiguous ||
        (claim.task && !identifier(claim.task.id)) ||
        (m.reservedFor != null && (m.reservedFor !== claim.task?.id || claim.task.status === 'cancelled')) ||
        (m.deliveryHold != null && !(m.deliveryHold === 'cancelled' && claim.task?.status === 'cancelled'))
      )
        return null
    }
    return queue.ready
  } catch {
    // Malformed rows or missing message fields cannot establish an empty queue.
    return null
  }
}

// A move previews a different worker's queue. Use the live task object,
// not a copy with a substituted worker: handoff reservations use identity.
/** @param {Project} project @param {string} to @param {Task} task @returns {DeferredContext[] | null} */
export function previewDeferred(project, to, task) {
  if (!project || !task || project.activityStale || project.storageHold || !identifier(project.id))
    return null
  try {
    const target = unique(project.workers, to)
    if (
      !target ||
      target.archived ||
      !unique(project.workers, task.worker) ||
      unique(project.tasks, task.id) !== task
    )
      return null
    if (task.planOnly) return []
    const ready = reviewedQueue(project, target, task)
    return ready && deferredPayload(project, ready)
  } catch {
    return null
  }
}
