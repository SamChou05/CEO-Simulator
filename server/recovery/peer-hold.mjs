import { identifier } from './identity.mjs'
import { timestamp } from '../attempt-evidence.mjs'

/** @typedef {import('../../src/types').Project} Project */
/** @typedef {import('../../src/types').Message & { resume?: string }} Message */
/** @typedef {{m: Message, linked: boolean, count: number}} Candidate */
/** @typedef {{id: string, from: string | null, to: string, at: number,
 * kind: 'message' | 'question' | 'handoff', state: Message['state'],
 * defer: boolean, dismissed: boolean, linked: boolean,
 * task?: string, resume?: string, attempt?: string}} PeerReceipt */
/** @typedef {{project: string, task: string, worker: string, attempt: string,
 * turn: string, messages: PeerReceipt[], total: number, related: boolean, hasLinked?: true}} PeerHold */

// Keep snapshot order within each group. A pending exchange must not
// crowd a verified task link out of the five available places.
/** @param {Map<string, Candidate>} candidates */
function* linkedFirst(candidates) {
  for (const linked of [true, false]) {
    for (const row of candidates.values()) if (row.linked === linked) yield row
  }
}

// A duplicate anywhere in the history makes a receipt ambiguous, including a
// closed message that would not itself block recovery. Index only candidates.
/** @param {Project} p @param {Map<string, Candidate>} candidates */
function receipts(p, candidates) {
  /** @type {PeerReceipt[]} */
  const messages = []
  if (!candidates.size) return messages
  for (const m of p.messages) {
    const row = candidates.get(m.id)
    if (row) row.count++
  }
  const uniqueWorker = new Map()
  for (const { id } of p.workers) if (identifier(id)) uniqueWorker.set(id, !uniqueWorker.has(id))
  for (const { m, linked, count } of linkedFirst(candidates)) {
    const { id, to, at, kind, state } = m
    const from = m.from ?? null
    if (
      count !== 1 ||
      !uniqueWorker.get(to) ||
      (from === null ? m.createdByUser === false : !uniqueWorker.get(from) || from === to) ||
      !timestamp(at) ||
      [m.task, m.resume, m.attempt].some((value) => value != null && !identifier(value)) ||
      (kind !== 'message' && kind !== 'question' && kind !== 'handoff') ||
      !['sent', 'received', 'acted'].includes(state) ||
      (m.defer !== undefined && typeof m.defer !== 'boolean') ||
      (m.dismissed !== undefined && typeof m.dismissed !== 'boolean')
    )
      continue
    messages.push({
      id,
      from,
      to,
      at,
      kind,
      state,
      defer: !!m.defer,
      dismissed: !!m.dismissed,
      linked,
      ...(m.task && { task: m.task }),
      ...(m.resume && { resume: m.resume }),
      ...(m.attempt && { attempt: m.attempt }),
    })
    if (messages.length === 5) break
  }
  return messages
}

// The caller verifies the original turn identity. Count every blocker before
// deciding which receipts can safely be opened, even if none can be shown.
/**
 * @param {Project} p
 * @param {import('../../src/types').Task & {peer?: boolean}} t
 * @param {import('../../src/types').Attempt & {dismissedQuestion?: string | boolean}} attempt
 * @param {boolean} [verifiedRevision] Only a verified Send back accounts for the continuation.
 * @returns {PeerHold | undefined}
 */
export function peerHold(p, t, attempt, verifiedRevision = false) {
  const related = !!(
    t.parent ||
    t.peer ||
    attempt.dismissedQuestion ||
    attempt.deliveries?.length ||
    attempt.deferred?.length ||
    p.tasks.some((row) => row.parent === t.id)
  )
  const worker = attempt.worker
  // A historical link still prevents recovery if the corresponding receipt
  // is ambiguous or beyond the display limit.
  let hasLinked = false
  let total = 0
  /** @type {Map<string, Candidate>} */
  const candidates = new Map()
  /** @type {Message[]} */
  const rows = p.messages
  for (const m of rows) {
    const linked = m.task === t.id || m.resume === t.id || m.attempt === attempt.id
    const pending = !m.dismissed && m.state !== 'acted' && (m.from === worker || m.to === worker)
    if (!linked && !pending) continue
    if (linked) hasLinked = true
    total++
    if (identifier(m.id)) candidates.set(m.id, { m, linked, count: 0 })
  }
  if (!total && !related && (!t.continuation || verifiedRevision)) return
  return {
    project: p.id,
    task: t.id,
    worker,
    attempt: attempt.id,
    turn: /** @type {string} */ (attempt.turn),
    messages: receipts(p, candidates),
    total,
    related: related || !!t.continuation,
    ...(hasLinked && { hasLinked: true }),
  }
}
