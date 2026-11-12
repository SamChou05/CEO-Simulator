import { queueAccountMismatch } from './accounts/handles.mjs'
import { automaticDeliveryCheck } from './completion-address.mjs'
import { identifier } from './attempt-evidence.mjs'
import { missionVersion } from './missions/authority.mjs'
import { pausedRecipientIndex } from './paused-recipient.mjs'
import { heldByPeerGuard } from './peer-guard.mjs'
import { requestDigest } from './request-digest.mjs'
import { queueReview, resumeQueues } from './resume-queue.mjs'
import { resolveTurnPlan } from './turn-settings.mjs'

const validRevision = (value = 0) => Number.isSafeInteger(value) && value >= 0

// Resuming an agent can steer pending messages into a live turn. Don't offer
// that authority from a different queued assignment or during a start.
function canReviewTasks(p, worker, catalog) {
  return (
    identifier(p.id) &&
    !p.activityStale &&
    (p.paused === undefined || typeof p.paused === 'boolean') &&
    (worker.accountId === undefined || identifier(worker.accountId)) &&
    (worker.codex == null || identifier(worker.codex)) &&
    validRevision(p.queueRevision) &&
    validRevision(worker.queueRevision) &&
    Number.isSafeInteger((worker.queueRevision ?? 0) + 1) &&
    !worker.run &&
    !worker.threadAccountMismatch &&
    !resolveTurnPlan(p, worker, catalog).hold
  )
}

// Index the project once. Hash the full queue and owner once per recipient,
// then only a fixed-size scope and one ID per eligible task or message. A
// submission derives just the requested version, still over the whole queue.
function resumeVersions(p, catalog, mismatch, target) {
  const queues = new Map()
  const versions = new Map()
  const taskVersions = new Map()
  const result = { queues, versions, taskVersions }
  if (p.demo || p.storageHold || !p.workers.some((w) => w.queuePaused)) return result
  const paused = pausedRecipientIndex(p)
  for (const rows of resumeQueues(p, target?.worker).values()) {
    const { worker, messages } = rows
    if (mismatch?.(worker)) continue
    const { queue, version } = queueReview(p, rows, mismatch)
    queues.set(worker, queue)
    let recipient
    const scope = () =>
      (recipient ??= [
        missionVersion(p, worker, catalog),
        worker.codex,
        worker.queueRevision ?? 0,
        worker.run?.key,
        worker.run?.turn,
        !!p.paused,
        p.queueRevision ?? 0,
        version,
      ])
    if (!target?.message && queue.tasks.length && canReviewTasks(p, worker, catalog)) {
      for (const id of queue.tasks) {
        if (target && id !== target.task) continue
        taskVersions.set(id, requestDigest(['resume-task-queue-v1', scope(), id]))
      }
    }
    if (target?.task) continue
    const matches = automaticDeliveryCheck(p, mismatch, rows.sources)
    for (const message of messages) {
      if (target && message.id !== target.message) continue
      if (paused(message) !== worker || heldByPeerGuard(p, message)) continue
      if (!matches(message)) continue
      versions.set(message.id, requestDigest(['resume-recipient-v2', scope(), message.id]))
    }
  }
  return result
}

export function recipientReview(p, messages, catalog, mismatch) {
  const { queues, versions, taskVersions } = resumeVersions(p, catalog, mismatch)
  if (versions.size)
    messages = messages.map((m) => {
      const resumeVersion = versions.get(m.id)
      return resumeVersion ? { ...m, resumeVersion } : m
    })
  return { queues, messages, taskVersions }
}

export function withRecipientResumes(p, messages, catalog, mismatch) {
  return recipientReview(p, messages, catalog, mismatch).messages
}

function currentVersions(c, p, target) {
  if (!identifier(target.worker) || !identifier(target.task ?? target.message) || c.runtimeWrites.hold(p))
    return
  return resumeVersions(p, c.modelCatalog(), (w) => queueAccountMismatch(c.client, w), target)
}

export function recipientResumeVersion(c, p, worker, id) {
  return currentVersions(c, p, { worker, message: id })?.versions.get(id)
}

export function taskQueueResumeVersion(c, p, worker, id) {
  return currentVersions(c, p, { worker, task: id })?.taskVersions.get(id)
}
