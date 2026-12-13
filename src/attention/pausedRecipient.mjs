/** @typedef {import('../types').Project} Project */
/** @typedef {import('../types').Message} Message */
/** @typedef {import('../types').Worker} Worker */

// Match exact IDs, including duplicates outside the active queue.
function byId(rows) {
  const unique = new Map()
  for (const row of rows) unique.set(row.id, unique.has(row.id) ? undefined : row)
  return unique
}

const questionKey = (worker, task, id) => JSON.stringify({ worker, task, id })

function openReviews(issues) {
  const held = new Set()
  const questions = new Set()
  for (const issue of issues) {
    if (issue.closed) continue
    held.add(issue.message)
    for (const id of issue.deliveries ?? []) held.add(id)
    for (const id of issue.stop?.questions ?? []) questions.add(questionKey(issue.worker, issue.task, id))
  }
  return { held, questions }
}

// One lookup per immutable snapshot. Don't index tasks for ordinary messages
// or historical reviews unless a queued delivery reaches those checks.
/** @param {Project} p @returns {(message:Message)=>Worker|undefined} */
export function pausedRecipientIndex(p) {
  let workers, tasks, reviews, senders
  const deliveries = new Map()
  return (m) => {
    if (
      m.state !== 'sent' ||
      m.attempt ||
      m.defer ||
      m.dismissed ||
      m.failed ||
      !m.to ||
      m.withdrawnAt != null ||
      m.reservedFor != null ||
      m.deliveryHold != null
    )
      return
    workers ??= byId(p.workers)
    const recipient = workers.get(m.to)
    if (!recipient?.queuePaused || recipient.archived) return
    const run = recipient.run
    if (run?.delivery === m.id || run?.stop || run?.planning) return
    if (run?.deliveries) {
      if (!deliveries.has(run)) deliveries.set(run, new Set(run.deliveries))
      if (deliveries.get(run).has(m.id)) return
    }
    if ('resume' in m && m.resume) {
      if (run) return
      tasks ??= byId(p.tasks)
      const task = tasks.get(m.resume)
      if (task?.worker !== m.to || task.status !== 'queued' || task.waitReason) return
    }
    reviews ??= openReviews(p.issues ?? [])
    if (reviews.held.has(m.id)) return
    if (m.kind === 'question' && m.task) {
      // The sender's run follows the first worker record, even for legacy duplicates.
      if (!senders) {
        senders = new Map()
        for (const w of p.workers) if (!senders.has(w.id)) senders.set(w.id, w.run)
      }
      const sender = senders.get(m.from)
      if (sender?.stop && sender.task === m.task) return
      if (reviews.questions.has(questionKey(m.from, m.task, m.id))) return
    }
    return recipient
  }
}

/** @param {Project} p @param {Message} m */
export function pausedRecipient(p, m) {
  return pausedRecipientIndex(p)(m)
}
