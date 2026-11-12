import { recipientResumeVersion, taskQueueResumeVersion } from './recipient-resume.mjs'
import { requestDigest } from './request-digest.mjs'
import { saveDraft } from './runtime-writes.mjs'
import { id } from './store.mjs'
import { check } from './validation.mjs'
import { phoneConfirmation } from './phone/guard.mjs'

// Commit the queue, event and receipt synchronously. A failed resume must
// leave the original queue paused even if Codex reconnects immediately.
export function pauseQueue(coordinator, p, a, key) {
  const recipient = a.type === 'resumeRecipient'
  const task = a.type === 'resumeTaskQueue'
  const reviewed = recipient || task
  const individual = reviewed || a.type === 'pauseWorker'
  const paused = reviewed ? false : a.paused
  const expected = a.expectedRevision
  const stale = task
    ? 'This assignment or the agent’s queue changed. Review the queue before resuming.'
    : recipient
      ? 'This message or the agent’s queue changed. Review the message before resuming.'
      : individual
        ? 'This agent’s queue changed. Review its current state before trying again.'
        : 'The project queue changed. Review its current state before trying again.'
  // Older project-wide controls sent only the desired boolean.
  const legacy = !individual && expected === undefined
  if (reviewed) {
    if (task)
      check(
        Object.keys(a).every((field) =>
          ['type', 'key', 'project', 'worker', 'id', 'expectedVersion'].includes(field),
        ),
        stale,
      )
    else
      check(
        !Object.hasOwn(a, 'paused') && !Object.hasOwn(a, 'expectedRevision'),
        'Use the message receipt to resume this queue.',
      )
    check(
      typeof a.id === 'string' &&
        a.id &&
        typeof a.expectedVersion === 'string' &&
        /^[a-f0-9]{64}$/i.test(a.expectedVersion),
      stale,
    )
  } else {
    check(legacy || (Number.isSafeInteger(expected) && expected >= 0), stale)
    check(typeof paused === 'boolean', 'Choose whether to pause this queue.')
  }
  check(individual ? typeof a.worker === 'string' && a.worker : a.worker === undefined, 'Invalid queue.')
  check(!coordinator.inflight.has(JSON.stringify([p.id, key])), 'Another action is using this request key.')
  const op = 'action:' + key
  // Preserve older pause receipts verbatim. An exact receipt retry stays a
  // no-op after delivery, archival or a later pause invalidates the version.
  const pauseRequest = reviewed
    ? requestDigest([task ? 'resume-task-queue-v1' : 'resume-recipient-v1', a])
    : JSON.stringify([a.type, a.worker, paused, expected])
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
  if (reviewed) {
    const version = task ? taskQueueResumeVersion : recipientResumeVersion
    check(
      !p.demo && worker.queuePaused === true && version(coordinator, p, a.worker, a.id) === a.expectedVersion,
      stale,
    )
    check(Number.isSafeInteger(revision) && revision >= 0, stale)
  } else check(legacy || revision === expected, stale)
  check(Number.isSafeInteger(revision + 1), stale)
  const receipt = { result: worker?.id, pauseRequest }
  const draft = { ...p, calls: { ...p.calls, [op]: receipt } }
  if (paused === !!queue[field]) {
    // Replaying a no-op after another tab changes the queue stays a no-op.
    saveDraft(coordinator, p, draft)
    p.calls[op] = receipt
    return receipt.result
  }

  const fields = { [field]: paused, queueRevision: revision + 1 }
  if (a[phoneConfirmation]) check(paused && !individual && a[phoneConfirmation](), stale)
  const event = {
    id: id(),
    at: Date.now(),
    worker: worker?.id ?? null,
    kind: 'settings',
    ref: worker?.id,
    text: worker
      ? (paused ? 'Paused' : 'Resumed') + ' ' + worker.name + '’s queue'
      : paused
        ? 'Paused new work and message delivery' + (a[phoneConfirmation] ? ' from paired phone' : '')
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
