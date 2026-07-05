import { waiting } from './scheduling.mjs'

export const sent = (p, key) =>
  p.messages.filter((m) => m.to === key && m.state === 'sent' && !m.failed && !m.dismissed)

// Replies can arrive before their task has finished, failed, or reached a
// dependency gate. They must never consume a standalone turn in that gap.
export function nextDelivery(p, workerId) {
  return sent(p, workerId).findLast((m) => {
    if (m.attempt) return false
    if (!m.resume) return true
    const t = p.tasks.find((x) => x.id === m.resume)
    return t?.worker === workerId && t.status === 'queued' && !t.waitReason
  })
}

// A failed asking turn may not have reached its normal transition to peer
// waiting. Both Resume controls must retain its questions and pending answers.
export function resumeTask(p, t) {
  t.status = 'queued'
  if (waiting(p, t.worker).some((m) => m.task === t.id)) t.peer = true
  for (const m of p.messages) {
    if (m.resume !== t.id || m.to !== t.worker || m.state !== 'sent' || m.dismissed) continue
    t.peer = true
    if (m.failed) {
      m.failed = false
      m.attempt = null
    }
  }
}
