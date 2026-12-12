import { saveDraft } from './runtime-writes.mjs'
import { id } from './store.mjs'
import { check } from './validation.mjs'

// Commit the queue, event and receipt synchronously. A failed resume must
// leave the original queue paused even if Codex reconnects immediately.
export function pauseQueue(coordinator, p, a, key) {
  const individual = a.type === 'pauseWorker'
  const expected = a.expectedRevision
  const stale = individual
    ? 'This agent’s queue changed. Review its current state before trying again.'
    : 'The project queue changed. Review its current state before trying again.'
  // Older project-wide controls sent only the desired boolean.
  const legacy = !individual && expected === undefined
  check(legacy || (Number.isSafeInteger(expected) && expected >= 0), stale)
  check(typeof a.paused === 'boolean', 'Choose whether to pause this queue.')
  check(individual ? typeof a.worker === 'string' && a.worker : a.worker === undefined, 'Invalid queue.')
  check(!coordinator.inflight.has(JSON.stringify([p.id, key])), 'Another action is using this request key.')
  const op = 'action:' + key
  const pauseRequest = JSON.stringify([a.type, a.worker, a.paused, expected])
  const prior = p.calls[op]
  if (prior) {
    check(prior.pauseRequest === pauseRequest, 'This request key already belongs to a different action.')
    return prior.result
  }

  let worker
  if (individual) {
    const matches = p.workers.filter((w) => w.id === a.worker)
    check(matches.length === 1, 'Choose one active agent by ID.')
    worker = matches[0]
    check(
      !worker.archived && !coordinator.archiving.has(worker),
      'Restore the agent before changing its queue.',
    )
  }
  const queue = worker || p
  const field = worker ? 'queuePaused' : 'paused'
  const revision = queue.queueRevision ?? 0
  check((legacy || revision === expected) && Number.isSafeInteger(revision + 1), stale)
  const receipt = { result: worker?.id, pauseRequest }
  const draft = { ...p, calls: { ...p.calls, [op]: receipt } }
  if (a.paused === !!queue[field]) {
    // Replaying a no-op after another tab changes the queue stays a no-op.
    saveDraft(coordinator, p, draft)
    p.calls[op] = receipt
    return receipt.result
  }

  const fields = { [field]: a.paused, queueRevision: revision + 1 }
  const event = {
    id: id(),
    at: Date.now(),
    worker: worker?.id ?? null,
    kind: 'settings',
    ref: worker?.id,
    text: worker
      ? (a.paused ? 'Paused' : 'Resumed') + ' ' + worker.name + '’s queue'
      : a.paused
        ? 'Paused new work and message delivery'
        : 'Resumed project queue',
  }
  draft.events = [event, ...p.events].slice(0, 200)
  if (worker) draft.workers = p.workers.map((w) => (w === worker ? { ...w, ...fields } : w))
  else Object.assign(draft, fields)
  saveDraft(coordinator, p, draft, [event])

  // Binding and live requests retain references to this worker and run.
  Object.assign(queue, fields)
  p.calls[op] = receipt
  p.events = draft.events
  coordinator.changed()
  coordinator.pump(p)
  return receipt.result
}
