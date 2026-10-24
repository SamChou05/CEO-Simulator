import { identifier, timestamp } from '../../server/attempt-evidence.mjs'
import type { attemptReceipts } from '../deferredAttachments'
import type { Attempt, Project, Task } from '../types'
import { correspondence, type CorrespondenceRow } from './correspondence'

// Correspondence verifies both ends of the exchange. A reply can move on
// retry, so a historical batch ID alone cannot identify its receiving run.
export function attemptReplies(p: Project, task: Task, receipts: ReturnType<typeof attemptReceipts>) {
  const result = new Map<Attempt, (CorrespondenceRow & { position?: number })[]>()
  if (
    p.activityStale ||
    p.storageHold ||
    !identifier(p.id) ||
    !p.messages?.some((m) => m.resume === task.id && m.attempt)
  )
    return result

  const rows = new Map<string, CorrespondenceRow>()
  const singles = new Map<Attempt, CorrespondenceRow | null>()
  for (const [question, row] of correspondence(p, task)) {
    if (!row || question.message.task !== task.id) continue
    const m = row.message
    if (
      !m.attempt ||
      m.resume !== task.id ||
      !identifier(m.id) ||
      !identifier(m.from) ||
      !identifier(m.replyTo) ||
      m.task === task.id ||
      m.defer ||
      typeof m.text !== 'string' ||
      !m.text.trim() ||
      m.withdrawnAt != null ||
      m.dismissed ||
      m.failed ||
      question.message.withdrawnAt != null ||
      question.message.failed ||
      question.message.defer ||
      !['received', 'acted'].includes(m.state) ||
      !timestamp(m.at) ||
      m.receivedAt == null ||
      !timestamp(m.receivedAt)
    )
      continue
    const run = receipts.confirmed(m.attempt)
    if (run?.task !== task) continue
    const a = run.attempt
    if (
      a.worker !== m.to ||
      (a.deferred !== undefined && (!Array.isArray(a.deferred) || a.deferred.includes(m.id))) ||
      m.at > a.startedAt ||
      m.receivedAt < a.startedAt ||
      (a.endedAt != null && (!timestamp(a.endedAt) || m.receivedAt > a.endedAt))
    )
      continue
    if (a.deliveries === undefined) singles.set(a, singles.has(a) ? null : row)
    else rows.set(m.id, row)
  }
  for (const [attempt, row] of singles) if (row) result.set(attempt, [row])
  for (const a of task.attempts ?? []) {
    const ids = a.deliveries
    if (!Array.isArray(ids) || ids.length < 2 || !ids.every(identifier) || new Set(ids).size !== ids.length)
      continue
    const batch = []
    for (const [index, id] of ids.entries()) {
      const row = rows.get(id)
      if (row?.message.attempt === a.id) batch.push({ ...row, position: index + 1 })
    }
    if (batch.length) result.set(a, batch)
  }
  return result
}
