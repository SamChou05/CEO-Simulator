import { threadAccountMismatch } from './accounts/routing.mjs'
import { identifier } from './attempt-evidence.mjs'
import { messagePairs } from './message-pairs.mjs'
import { missionVersion } from './missions/authority.mjs'
import { pausedRecipientIndex } from './paused-recipient.mjs'
import { heldByPeerGuard } from './peer-guard.mjs'
import { requestDigest } from './request-digest.mjs'

// A receipt is a shortcut to the same whole-queue operation as the thread.
// Bind it to the displayed delivery, both pause controls and recipient profile.
// Never persist the derived version or trust a previous snapshot's eligibility.
function resumeVersions(p, catalog, mismatch, onlyId) {
  if (p.demo || p.storageHold || !p.workers.some((w) => w.queuePaused)) return
  const paused = pausedRecipientIndex(p)
  const recipients = new Map()
  const versions = new Map()
  let pairs
  for (const message of p.messages) {
    const { id } = message
    // A click needs only one digest. Pairing still checks the entire history.
    if (onlyId !== undefined && id !== onlyId) continue
    const worker = paused(message)
    if (!worker || !identifier(id) || heldByPeerGuard(p, message) || mismatch?.(worker)) continue
    pairs ??= messagePairs(p)
    const pair = pairs(message)
    if (!pair) continue
    if (message.replyTo != null || message.resume != null) {
      if (pair.reply !== message || message.resume !== pair.question?.task) continue
    }
    if (!recipients.has(worker)) {
      recipients.set(worker, [
        missionVersion(p, worker, catalog),
        worker.codex,
        worker.queueRevision ?? 0,
        worker.run?.key,
        worker.run?.turn,
        !!p.paused,
        p.queueRevision ?? 0,
      ])
    }
    versions.set(id, requestDigest(['resume-recipient-v1', recipients.get(worker), message, pair.question]))
  }
  return versions
}

export function withRecipientResumes(p, messages, catalog, mismatch) {
  const versions = resumeVersions(p, catalog, mismatch)
  if (!versions?.size) return messages
  return messages.map((m) => {
    const resumeVersion = versions.get(m.id)
    return resumeVersion ? { ...m, resumeVersion } : m
  })
}

export function recipientResumeVersion(c, p, worker, id) {
  if (c.runtimeWrites.hold(p) || !p.messages.some((m) => m.id === id && m.to === worker)) return
  return resumeVersions(p, c.modelCatalog(), (w) => threadAccountMismatch(c.client, w), id)?.get(id)
}
