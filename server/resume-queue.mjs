import { assignmentVersion } from './assignment-version.mjs'
import { identifier } from './attempt-evidence.mjs'
import { deliveryBatch, nextDelivery } from './delivery.mjs'
import { messagePairs } from './message-pairs.mjs'
import { requestDigest } from './request-digest.mjs'

function unique(rows) {
  const index = new Map()
  for (const row of rows) index.set(row.id, index.has(row.id) ? undefined : row)
  return index
}

// Group once in stored order. A collision anywhere in history invalidates a
// link, but unrelated turns and receipts never enter the review digest.
export function resumeQueues(p, onlyWorker, recipients) {
  const workers = unique(p.workers)
  const queues = new Map()
  for (const w of workers.values()) {
    if (onlyWorker !== undefined && w?.id !== onlyWorker) continue
    if (
      (recipients ? recipients.has(w?.id) : w?.queuePaused === true) &&
      w &&
      !w.archived &&
      identifier(w.id)
    )
      queues.set(w.id, { worker: w, tasks: [], messages: [], questions: [] })
  }
  if (!queues.size) return queues
  const tasks = unique(p.tasks)
  for (const rows of queues.values()) rows.sources = tasks
  for (const t of p.tasks) {
    const rows = queues.get(t.worker)
    if (!rows || (t.status !== 'queued' && t.status !== 'waiting')) continue
    if (!identifier(t.id) || tasks.get(t.id) !== t) queues.delete(t.worker)
    else rows.tasks.push(t)
  }
  let pairs
  for (const m of p.messages) {
    const rows = queues.get(m.to)
    if (!rows || m.state !== 'sent' || m.attempt || m.failed || m.dismissed || m.withdrawnAt != null) continue
    pairs ??= messagePairs(p)
    const pair = pairs(m)
    if (
      !identifier(m.id) ||
      !pair ||
      (m.from != null && (!identifier(m.from) || !workers.get(m.from))) ||
      ((m.replyTo != null || m.resume != null) &&
        (pair.reply !== m || m.resume !== pair.question?.task || !identifier(m.replyTo))) ||
      (m.resume != null && (!identifier(m.resume) || pair.request?.worker !== m.to))
    ) {
      queues.delete(m.to)
      continue
    }
    rows.messages.push(m)
    if (pair.question) rows.questions.push(pair.question)
  }
  return queues
}

export function queueReview(p, { worker, tasks, messages, questions, sources }, mismatch) {
  const queue = { tasks: tasks.map((t) => t.id), messages: [], deferred: [] }
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.defer) queue.deferred.push(m.id)
    else queue.messages.push(m.id)
  }
  // Selection is per recipient. Preserve newest-first input to nextDelivery
  // and let deliveryBatch order the replies (the budget head can come later).
  // Other scheduler gates still apply before a turn can start.
  if (!worker.run && queue.messages.length) {
    const scope = { ...p, tasks, messages }
    const head = nextDelivery(scope, worker.id, { mismatch, sources })
    if (head) queue.next = deliveryBatch(scope, head).map((m) => m.id)
  }
  const version = requestDigest([
    queue,
    tasks.map((t) => {
      const state = [assignmentVersion(t), t.status, t.waitReason, t.planOnly, t.continuation]
      // A retry may leave the goal and queue position unchanged. Only pin
      // the latest attempt, keeping the original digest for unstarted work.
      const last = t.attempts?.at(-1)
      if (last) state.push([t.attempts.length, last.id, last.worker, last.turn, last.status])
      return state
    }),
    messages,
    questions,
  ])
  return { queue, version }
}
