import { recipientKey } from './delegation-target.mjs'
import { handoffSourceTuple, taskEvidence } from './evidence.mjs'

/** @typedef {import('../src/types').Project} Project */
/** @typedef {import('../src/types').Message} Message */
/** @typedef {import('../src/types').Task} Task */
/** @typedef {import('./evidence.mjs').HandoffEvidence} HandoffEvidence */

/** @param {HandoffEvidence} original @param {import('./evidence.mjs').TaskEvidence | null | undefined} other */
function sameReference(original, other) {
  if (other?.kind !== 'handoff' || other.edited !== false || other.text !== original.text) return false
  const saved = handoffSourceTuple(other.source)
  return handoffSourceTuple(original.source).every((value, i) => value === saved[i])
}

/** @param {Message | undefined} m */
function sentHandoff(m) {
  return (
    m?.kind === 'handoff' &&
    m.defer === true &&
    m.state === 'sent' &&
    m.receivedAt == null &&
    m.actedAt == null &&
    m.replyTo == null
  )
}

/** @param {Message | undefined} m */
export function pendingHandoff(m) {
  return sentHandoff(m) && m.attempt == null && !m.failed && !m.dismissed && m.withdrawnAt == null
}

// Only the three reviewed fields enter evidence. Preserve field boundaries even
// if the result contains a second "Files" heading or literal control characters.
/** @param {Project} p @param {Message | undefined} m */
function record(p, m, { includeFailed = false } = {}) {
  if (
    !m ||
    m.kind !== 'handoff' ||
    (!['received', 'acted'].includes(m.state) && !sentHandoff(m)) ||
    (m.failed && !includeFailed) ||
    m.dismissed ||
    m.withdrawnAt != null ||
    m.from === m.to ||
    typeof m.text !== 'string' ||
    !m.text.trim() ||
    [m.files, m.remaining].some((v) => v !== undefined && typeof v !== 'string')
  )
    return
  const [original, duplicate] = p.messages.filter((item) => item.id === m.id)
  if (m !== original || duplicate) return
  const senders = p.workers.filter((w) => w.id === m.from)
  const recipients = p.workers.filter((w) => w.id === m.to)
  if ((m.from != null && senders.length !== 1) || recipients.length !== 1) return
  /** @type {HandoffEvidence} */
  const evidence = {
    kind: 'handoff',
    edited: false,
    text: JSON.stringify({ result: m.text, remaining: m.remaining || '', files: m.files || '' }, null, 2),
    source: {
      project: p.id,
      message: m.id,
      from: m.from ?? null,
      to: m.to,
      at: m.at,
      createdByUser: !!m.createdByUser,
      task: m.task ?? null,
      replyTo: m.replyTo ?? null,
    },
  }
  return { evidence, recipient: recipients[0], sender: senders[0] }
}

// After a lost turn/start, clearing the delivery warning also clears
// m.attempt. The attempt's persisted deferred IDs still prove this handoff
// was reserved. Queue order cannot tell us which cancelled task ran last.
/** @param {Project} p @param {Message | undefined} m
 * @returns {{ task: Task | undefined, ambiguous: boolean }} */
export function handoffClaim(p, m) {
  const none = { task: undefined, ambiguous: false }
  const conflict = { task: undefined, ambiguous: true }
  if (!m || !sentHandoff(m) || m.dismissed || m.withdrawnAt != null) return none
  const current = record(p, m, { includeFailed: true })
  if (!current) return conflict
  const linked = p.tasks.filter((t) => t.worker === m.to && sameReference(current.evidence, t.evidence))
  const active = linked.filter((t) => t.status !== 'cancelled')
  if (active.length > 1) return conflict
  let task = active[0]
  if (!task) {
    const reserved = []
    for (const row of linked) {
      const attempt = row.attempts?.findLast(
        (a) =>
          a.worker === m.to &&
          Array.isArray(a.deferred) &&
          a.deferred.includes(m.id) &&
          (m.attempt == null || m.attempt === a.id),
      )
      if (attempt) reserved.push({ task: row, at: attempt.startedAt })
    }
    if (!reserved.length) return none
    if (reserved.length > 1) {
      if (m.attempt != null || reserved.some((r) => !Number.isSafeInteger(r.at))) return conflict
      reserved.sort((a, b) => b.at - a.at)
      if (reserved[0].at === reserved[1].at) return conflict
    }
    task = reserved[0].task
  }
  return { task, ambiguous: p.tasks.some((other) => other !== task && other.id === task.id) }
}

/** @param {Project} p @param {Message | undefined} m */
export function boundHandoffTask(p, m) {
  return handoffClaim(p, m).task
}

// Receipts can progress after submission. Only immutable fields determine
// whether the saved assignment still links back to this exact message.
/** @param {Project} p @param {HandoffEvidence} evidence */
export function originalHandoff(p, evidence) {
  const message = p.messages.find((m) => m.id === evidence.source.message)
  const current = record(p, message)
  if (current && sameReference(current.evidence, evidence)) return message
}

/** @param {Project} p @param {Message | undefined} m */
export function reviewHandoff(p, m) {
  if (!m || p.demo) return
  const current = record(p, m)
  if (!current || current.recipient.archived) return
  const { evidence, recipient, sender } = current
  const prior = p.tasks.filter((t) => t.worker === recipient.id && sameReference(evidence, t.evidence))
  const pending = pendingHandoff(m)
  if (m.state === 'sent') {
    if (!pending) return
    const claim = handoffClaim(p, m)
    if (claim.ambiguous || (claim.task && claim.task.status !== 'cancelled')) return
  }
  if (prior.length) {
    const linked = new Set(prior.map((t) => t.id))
    if (linked.size !== prior.length || p.tasks.filter((t) => linked.has(t.id)).length !== linked.size) return
  }
  // A second assignment is an explicit choice. A competing tab must refresh
  // its preview first, even if the first task has already ended.
  const expectedHandoff = JSON.stringify([
    handoffSourceTuple(evidence.source),
    recipientKey(p, recipient),
    !!recipient.lead,
    !!recipient.queuePaused,
    !!p.paused,
    sender?.name,
    !!p.defaultReview,
    m.state,
    m.attempt,
    m.receivedAt,
    m.actedAt,
    prior.map((t) => t.id).sort(),
  ])
  return { ...current, pending, prior, expectedHandoff }
}

export function verifyHandoffEvidence(p, target, action, evidence) {
  if (evidence?.kind !== 'handoff' && action.expectedHandoff === undefined) return
  const m = p.messages.find((item) => item.id === evidence?.source?.message)
  const current = reviewHandoff(p, m)
  if (
    !current ||
    action.type !== 'task' ||
    action.parent ||
    action.planOnly ||
    action.worker !== current.recipient.id ||
    target !== current.recipient ||
    action.expectedHandoff !== current.expectedHandoff ||
    !sameReference(current.evidence, evidence)
  )
    throw new Error(
      'The handoff, recipient or linked assignments changed. Review the original handoff again.',
    )
}

// Guard before an active turn can be interrupted for a move. An unchanged
// snapshot remains editable even if its source has since disappeared.
export function checkHandoffUpdate(task, target, action) {
  const saved = task.evidence
  if (saved?.kind !== 'handoff' && action.evidence?.kind !== 'handoff') return
  if (
    saved?.kind !== 'handoff' ||
    action.type === 'reassign' ||
    (action.type === 'editTask' &&
      (saved.source.to !== task.worker ||
        action.worker !== task.worker ||
        target?.id !== task.worker ||
        (action.evidence !== undefined && !sameReference(saved, taskEvidence(action.evidence)))))
  )
    throw new Error('The handoff and its recipient are fixed. Start a new task to choose another agent.')
}
