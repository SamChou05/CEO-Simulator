import { recipientKey } from './delegation-target.mjs'
import { handoffSourceTuple, taskEvidence } from './evidence.mjs'

/** @typedef {import('../src/types').Project} Project */
/** @typedef {import('../src/types').Message} Message */
/** @typedef {import('./evidence.mjs').HandoffEvidence} HandoffEvidence */

/** @param {HandoffEvidence} original @param {import('./evidence.mjs').TaskEvidence | null | undefined} other */
function sameReference(original, other) {
  if (other?.kind !== 'handoff' || other.edited !== false || other.text !== original.text) return false
  const saved = handoffSourceTuple(other.source)
  return handoffSourceTuple(original.source).every((value, i) => value === saved[i])
}

// Only the three reviewed fields enter evidence. Preserve field boundaries even
// if the result contains a second "Files" heading or literal control characters.
/** @param {Project} p @param {Message | undefined} m */
function record(p, m) {
  if (
    !m ||
    m.kind !== 'handoff' ||
    !['received', 'acted'].includes(m.state) ||
    m.failed ||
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
  return { ...current, prior, expectedHandoff }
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
