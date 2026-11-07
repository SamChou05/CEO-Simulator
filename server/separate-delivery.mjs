import { assignmentVersion } from './assignment-version.mjs'
import { identifier, timestamp } from './attempt-evidence.mjs'
import { automaticDeliveryCheck } from './completion-address.mjs'
import { validDeferredId } from './deferred-messages.mjs'
import { missionVersion } from './missions/authority.mjs'
import { writeQueue } from './queue-write.mjs'
import { requestDigest } from './request-digest.mjs'
import { queueReview, resumeQueues } from './resume-queue.mjs'
import { openIssue, terminal } from './scheduling.mjs'
import { charge } from './usage/budget.mjs'
import { check } from './validation.mjs'
import { firstDispatch } from './withdraw-message.mjs'
import { uniqueWorker } from './worker-location.mjs'

function sourceMatches(p, m, source) {
  return (
    source?.status === 'completed' &&
    source.worker === m.from &&
    !source.planOnly &&
    !source.proposal &&
    m.usageRoot === charge(p, source).root &&
    (!m.oneTime || source.completionUpdate?.defer === true)
  )
}

// A recipient may already have reviewed exactly which deferred IDs will
// accompany a moved task. Never change those choices behind the review.
function separateVersions(p, catalog, mismatch, target) {
  const versions = new Map()
  if (
    p.demo ||
    p.storageHold ||
    p.activityStale ||
    !identifier(p.id) ||
    !p.messages.some((m) => m.completionRule && m.defer && m.state === 'sent' && !m.dismissed)
  )
    return versions
  const pending = firstDispatch(p, true)
  if (!pending.size || (target !== undefined && !pending.has(target))) return versions
  const recipients = new Set([...pending.values()].map((m) => m.to))
  const tasks = new Map()
  for (const t of p.tasks) {
    tasks.set(t.id, tasks.has(t.id) ? undefined : t)
    if (
      !terminal(t) &&
      (t.moveNote?.skipDeferred !== undefined ||
        t.moveNote?.onlyDeferred !== undefined ||
        t.resultFilter !== undefined)
    ) {
      recipients.delete(t.worker)
      recipients.delete(t.moveNote?.worker)
      recipients.delete(t.resultFilter?.worker)
    }
  }
  if (!recipients.size) return versions
  const matches = automaticDeliveryCheck(p, mismatch, tasks)
  const profiles = new Map()
  function profile(w) {
    if (!profiles.has(w))
      profiles.set(w, [missionVersion(p, w, catalog), w.codex, !!w.queuePaused, w.queueRevision ?? 0])
    return profiles.get(w)
  }
  // Include all recipient work, not just the selected receipt. A newly
  // arrived task, answer or competing dispatch invalidates an open review.
  for (const rows of resumeQueues(p, pending.get(target)?.to, recipients).values()) {
    const to = rows.worker
    if (to.run || openIssue(p, to.id)) continue
    let queue
    for (const m of rows.messages) {
      if ((target !== undefined && m.id !== target) || pending.get(m.id) !== m) continue
      if (
        !validDeferredId(m.id) ||
        !identifier(m.task) ||
        !identifier(m.completionRule) ||
        !timestamp(m.at) ||
        typeof m.text !== 'string' ||
        !m.text.trim() ||
        m.from === m.to ||
        m.result != null ||
        m.updateId ||
        m.noteSource ||
        m.missionQuestion ||
        m.files ||
        m.remaining ||
        m.reservedFor ||
        m.deliveryHold ||
        !matches(m)
      )
        continue
      const from = uniqueWorker(p, m.from)
      const source = tasks.get(m.task)
      if (!from || from.archived || !sourceMatches(p, m, source)) continue
      queue ??= queueReview(p, rows, mismatch).version
      versions.set(
        m.id,
        requestDigest([
          'separate-delivery-v1',
          p.id,
          m.id,
          profile(from),
          profile(to),
          assignmentVersion(source),
          queue,
          !!p.paused,
          p.queueRevision ?? 0,
          p.usage?.limits,
          p.usage?.ceilings?.[m.usageRoot],
        ]),
      )
    }
  }
  return versions
}

export function withSeparateDeliveries(p, messages, catalog, mismatch) {
  const versions = separateVersions(p, catalog, mismatch)
  if (!versions.size) return messages
  return messages.map((m) => {
    const separateDeliveryVersion = versions.get(m.id)
    return separateDeliveryVersion ? { ...m, separateDeliveryVersion } : m
  })
}

const requestFields = new Set(['type', 'key', 'project', 'id', 'expectedVersion'])

export function deliverSeparately(c, p, a) {
  check(!c.runtimeWrites.hold(p), 'Retry saving project activity before changing delivery.')
  check(
    Object.keys(a).every((key) => requestFields.has(key)) &&
      validDeferredId(a.id) &&
      typeof a.expectedVersion === 'string' &&
      separateVersions(p, c.modelCatalog(), (w) => c.archiving.has(w) || c.queueMismatch(w), a.id).get(
        a.id,
      ) === a.expectedVersion,
    'The update or recipient queue changed. Review the latest receipt before requesting a separate turn.',
  )
  const result = writeQueue(c, p, a, (draft, log) => {
    const message = draft.messages.find((m) => m.id === a.id)
    // Preserve the exact receipt, authorship, account bindings and budget.
    // The dedicated turn uses normal dispatch and can wait or be withdrawn.
    delete message.defer
    message.separateDeliveryAt = Date.now()
    log(message.to, 'message', 'Requested separate delivery of an automatic update', message.id)
    return message.id
  })
  c.pump(p)
  return result
}
