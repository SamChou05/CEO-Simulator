import { threadAccountMismatch } from './accounts/routing.mjs'
import { identifier } from './attempt-evidence.mjs'
import { missionVersion } from './missions/authority.mjs'
import { pausedRecipientIndex } from './paused-recipient.mjs'
import { heldByPeerGuard } from './peer-guard.mjs'
import { requestDigest } from './request-digest.mjs'
import { queueReview, resumeQueues } from './resume-queue.mjs'

// Hash the pending work once per recipient. Each eligible receipt gets a
// distinct version even though it would release the same whole queue.
function resumeVersions(p, catalog, mismatch, onlyWorker, onlyId) {
  const queues = new Map()
  const versions = new Map()
  if (p.demo || p.storageHold || !p.workers.some((w) => w.queuePaused)) return { queues, versions }
  const paused = pausedRecipientIndex(p)
  for (const rows of resumeQueues(p, onlyWorker).values()) {
    const { worker, messages } = rows
    if (mismatch?.(worker)) continue
    const { queue, version } = queueReview(p, rows)
    queues.set(worker, queue)
    let recipient
    for (const message of messages) {
      if (onlyId !== undefined && message.id !== onlyId) continue
      if (paused(message) !== worker || heldByPeerGuard(p, message)) continue
      recipient ??= [
        missionVersion(p, worker, catalog),
        worker.codex,
        worker.queueRevision ?? 0,
        worker.run?.key,
        worker.run?.turn,
        !!p.paused,
        p.queueRevision ?? 0,
        version,
      ]
      versions.set(message.id, requestDigest(['resume-recipient-v2', recipient, message.id]))
    }
  }
  return { queues, versions }
}

export function recipientReview(p, messages, catalog, mismatch) {
  const { queues, versions } = resumeVersions(p, catalog, mismatch)
  if (versions.size)
    messages = messages.map((m) => {
      const resumeVersion = versions.get(m.id)
      return resumeVersion ? { ...m, resumeVersion } : m
    })
  return { queues, messages }
}

export function withRecipientResumes(p, messages, catalog, mismatch) {
  return recipientReview(p, messages, catalog, mismatch).messages
}

export function recipientResumeVersion(c, p, worker, id) {
  if (!identifier(worker) || !identifier(id) || c.runtimeWrites.hold(p)) return
  return resumeVersions(
    p,
    c.modelCatalog(),
    (w) => threadAccountMismatch(c.client, w),
    worker,
    id,
  ).versions.get(id)
}
