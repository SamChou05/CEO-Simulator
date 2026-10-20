import { identifier } from '../../server/attempt-evidence.mjs'
import { receivedQuestion } from '../../server/peer-exchange.mjs'
import { peerLabels } from '../peerLabels'
import { attemptReceipts } from '../deferredAttachments'
import { priorReceipt } from '../messageDelivery'
import { uniqueById } from '../records'
import type { Project } from '../types'
import type { Row } from './summary.mjs'

// The waiting reason already verified the paused return via messagePairs.
// Check the original assignment and both current endpoints once per card.
export function cardPeers(p: Project) {
  const peers = peerLabels(p.workers)
  const tasks = new Map(uniqueById(p.tasks).map((t) => [t.id, t]))
  const messages = new Map(uniqueById(p.messages).map((m) => [m.id, m]))
  const answered = new Set(p.messages.map((m) => m.replyTo))
  let receipts: ReturnType<typeof attemptReceipts> | undefined
  return (row: Row) => {
    const wait = row.peerWait
    if (!wait) return
    const q = messages.get(wait.question)
    const task = q?.task && tasks.get(q.task)
    const delivery = row.panel.kind === 'message'
    if (
      p.activityStale ||
      p.storageHold ||
      row.project !== p ||
      !q?.from ||
      !task ||
      ![p.id, q.id, q.from, q.to, task.id].every(identifier) ||
      q.from === q.to ||
      (delivery ? q.to : q.from) !== row.worker ||
      task.worker !== q.from ||
      (delivery ? q.id : task.id) !== row.panel.id ||
      q.replyTo ||
      q.resume ||
      q.withdrawnAt != null ||
      !(task.at <= q.at)
    )
      return null
    const asker = peers.worker(q.from)
    const specialist = peers.worker(q.to)
    // A saved reply belongs to the asker's queue after its author is archived.
    if (!asker || !specialist || asker.archived || (specialist.archived && !wait.reply)) return null
    if ('senderAttempt' in q && q.senderAttempt !== undefined) {
      receipts ??= attemptReceipts(p)
      const run = typeof q.senderAttempt === 'string' && receipts.confirmed(q.senderAttempt)
      if (!run || run.task !== task || run.attempt.worker !== asker.id) return null
    }
    if (wait.reply) {
      const reply = messages.get(wait.reply)
      if (!reply || reply.replyTo !== q.id || reply.receivedAt != null || q.failed) return null
      const note = wait.byUser ? 'You replied on behalf of ' + specialist.name : 'Reply queued'
      return {
        owner: asker,
        from: specialist.name,
        to: asker.name,
        note:
          note + (p.paused ? ' · Project queue also paused' : ' · Resume the agent queue from the receipt.'),
      }
    }
    if (
      answered.has(q.id) ||
      q.defer ||
      q.result !== undefined ||
      q.actedAt != null ||
      (q.state !== 'sent' && !receivedQuestion(q))
    )
      return null
    return {
      owner: delivery ? specialist : asker,
      from: asker.name,
      to: specialist.name,
      note: delivery ? row.detail : priorReceipt(q) ? 'Retry pending' : q.text,
    }
  }
}
