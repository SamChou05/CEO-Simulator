import { readableDecision } from './decision-gates.mjs'
import { brief, briefReceipt } from './project-brief.mjs'

// Review the saved entry itself. A linked conversation can change or disappear
// independently. Never copy chat, decision history or unrelated notes into a write.
export function guidanceRef(n) {
  return {
    id: n.id,
    at: n.at,
    revision: n.revision === undefined ? 1 : n.revision,
    text: n.text,
    worker: n.worker,
    suggestedGuidance: n.suggestedGuidance,
  }
}

export function eligibleEntry(n, decision) {
  return (
    !!n &&
    !n.withdrawn &&
    Number.isSafeInteger(n.at) &&
    (decision ? readableDecision(n) : !n.decision && readableDecision({ ...n, decision: true }))
  )
}

function matches(p, ref, decision) {
  if (!ref) return false
  const notes = p.notes.filter((n) => n.id === ref.id)
  const n = notes[0]
  return (
    notes.length === 1 &&
    eligibleEntry(n, decision) &&
    n.at === ref.at &&
    guidanceRef(n).revision === ref.revision &&
    n.text === ref.text &&
    n.worker === ref.worker &&
    n.suggestedGuidance === ref.suggestedGuidance
  )
}

export function guidanceConflict(p, source, target, recent) {
  if (!matches(p, source, false))
    return 'The finding changed or is unavailable. Reopen the saved finding to review it again.'
  if (target !== undefined && !matches(p, target, true))
    return 'The decision changed or was withdrawn. Reopen the finding and review the current decision.'
  if (recent !== undefined) {
    const active = briefReceipt(p).decisions
    if (
      !Array.isArray(recent) ||
      active.length !== recent.length ||
      active.some(({ id, revision }, i) => id !== recent[i]?.id || revision !== recent[i]?.revision)
    )
      return 'Recent decisions changed. Edit the proposal and review the new preview.'
  }
}

// Creating prepends a decision. Revising one preserves its position, including
// when it is outside the ten recent decisions sent in background context.
export function previewGuidance(p, target, text) {
  const ids = briefReceipt(p).decisions
  let notes
  if (target) notes = p.notes.map((n) => (n.id === target.id ? { ...n, text } : n))
  else {
    // The real ID is the request key and doesn't exist until approval.
    const taken = new Set(p.notes.map((n) => n.id))
    let pending = 'pending'
    while (taken.has(pending)) pending += '_'
    notes = [{ id: pending, decision: true, text }, ...p.notes]
  }
  const decisions = brief({ ...p, notes }).decisions
  return { recent: ids, decisions, included: !target || ids.some((ref) => ref.id === target.id) }
}

export function checkGuidance(p, a) {
  const { source, target, recent, decline } = a.guidance ?? {}
  const invalid = 'Review the finding and proposed decision before approval.'
  if (
    a.type !== 'note' ||
    !source ||
    [a.worker, a.source, a.sourceAt, a.sourceRole, a.sourceDigest].some((field) => field !== undefined)
  )
    throw new Error(invalid)
  if (decline !== undefined) {
    if (
      decline !== true ||
      target !== undefined ||
      recent !== undefined ||
      a.id !== source.id ||
      a.expectedRevision !== source.revision ||
      a.text !== undefined ||
      a.decision !== undefined ||
      typeof source.suggestedGuidance !== 'string' ||
      !source.suggestedGuidance.trim()
    )
      throw new Error('Review the current suggestion before declining.')
  } else if (
    a.decision !== true ||
    !Array.isArray(recent) ||
    a.id !== target?.id ||
    a.expectedRevision !== target?.revision ||
    typeof a.text !== 'string' ||
    !a.text.trim() ||
    a.text.includes('\0') ||
    a.text.trim() === target?.text
  )
    throw new Error(invalid)
  const conflict = guidanceConflict(p, source, target, recent)
  if (conflict) throw new Error(conflict)
  return p.notes.find((n) => n.id === source.id)
}
