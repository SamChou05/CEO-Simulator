import { nextDelivery } from './delivery.mjs'
import { queueHead } from './queue-head.mjs'
import { openIssue } from './scheduling.mjs'

// The model catalog belongs to the connection. Derive these requests from
// the current queue on each snapshot so a reconnect needs no saved answer.
export function effortAlerts(p, workers, usage) {
  if (p.demo || p.paused || p.storageHold || !p.effortPolicy || p.effortPolicy === 'off') return []
  const covered = new Set(usage.waits.filter((wait) => wait.kind !== 'capacity').map((wait) => wait.worker))
  for (const t of p.tasks) if (t.status === 'working' || t.status === 'blocked') covered.add(t.worker)
  const alerts = []
  for (const w of workers) {
    if (!w.effortHold || w.run || w.archived || w.queuePaused || covered.has(w.id) || openIssue(p, w.id))
      continue
    // Match dispatch order, including replies bound to a resumed assignment.
    // A deferred note alone, or an assignment awaiting a peer, needs no alert.
    const head = queueHead(p, w, nextDelivery(p, w.id))
    if (!head) continue
    const { task, delivery } = head
    const source = delivery ?? task
    alerts.push({
      // Reordering work changes the links, but shouldn't notify the user twice.
      id: 'effort:' + w.id,
      kind: 'effort',
      worker: w.id,
      ...(task && { task: task.id }),
      ...(delivery && { message: delivery.id }),
      title: 'Review reasoning settings for ' + w.name,
      reason: w.effortHold,
      at: source.at ?? 0,
    })
  }
  return alerts
}
