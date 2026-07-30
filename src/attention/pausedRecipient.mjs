// An agent pause gates starts and steering. A reservation already in flight
// keeps its own outcome. Stop and exchange reviews have separate controls.
/** @param {import('../types').Project} p @param {import('../types').Message} m */
export function pausedRecipient(p, m) {
  if (m.state !== 'sent' || m.attempt || m.defer || m.dismissed || m.failed || !m.to) return
  const workers = p.workers.filter((w) => w.id === m.to)
  const recipient = workers[0]
  if (workers.length !== 1 || !recipient.queuePaused || recipient.archived) return
  const run = recipient.run
  if (run?.delivery === m.id || run?.deliveries?.includes(m.id) || run?.stop || run?.planning) return
  if ('resume' in m && m.resume) {
    const tasks = p.tasks.filter((t) => t.id === m.resume)
    const task = tasks[0]
    if (run || tasks.length !== 1 || task.worker !== m.to || task.status !== 'queued' || task.waitReason)
      return
  }
  const question = m.kind === 'question' && m.task
  if (question) {
    const sender = p.workers.find((w) => w.id === m.from)?.run
    if (sender?.stop && sender.task === m.task) return
  }
  if (
    p.issues.some(
      (i) =>
        !i.closed &&
        (i.message === m.id ||
          i.deliveries?.includes(m.id) ||
          (question && i.worker === m.from && i.task === m.task && i.stop?.questions?.includes(m.id))),
    )
  )
    return
  return recipient
}
