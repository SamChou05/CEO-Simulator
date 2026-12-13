import { decisionText } from './question-title.mjs'
import { checkGuidance } from './finding-guidance.mjs'
import { createHash } from 'node:crypto'
import { affectedTasks, decisionBlocks, decisionWaitReason } from './decision-gates.mjs'

// A refresh can reuse both item ID and timestamp with different text. Verify
// the raw Chat item independently of the developer's editable summary.
function attachSource(p, a, note) {
  if ([a.worker, a.source, a.sourceRole, a.sourceAt, a.sourceDigest].every((v) => v === undefined)) return
  const workers = p.workers.filter((w) => w.id === a.worker)
  if (typeof a.worker !== 'string' || !a.worker || workers.length !== 1) throw new Error('Thread not found')
  const items = (workers[0].chat ?? []).filter((c) => c.id === a.source)
  const item = items[0]
  const stale = 'The original chat item changed or is unavailable. Reopen it before saving.'
  if (
    typeof a.source !== 'string' ||
    !a.source.trim() ||
    items.length !== 1 ||
    typeof item.text !== 'string' ||
    typeof item.role !== 'string' ||
    item.role !== a.sourceRole ||
    !Number.isFinite(item.at) ||
    item.at !== a.sourceAt
  )
    throw new Error(stale)
  const sourceDigest = createHash('sha256').update(JSON.stringify(item.text)).digest('hex')
  if (sourceDigest !== a.sourceDigest) throw new Error(stale)
  const same = (n) => n.worker === a.worker && n.source === item.id
  if (p.notes.some((n) => same(n) || n.sources?.some(same)))
    throw new Error('This chat item is already saved in the project brief.')
  Object.assign(note, {
    worker: a.worker,
    source: item.id,
    sourceRole: item.role,
    sourceAt: item.at,
    sourceDigest,
  })
}

// Source links are immutable. Only the text in the brief can be corrected.
// Withdrawing a decision keeps its history for work that used it.
export function updateNote(p, a, now = Date.now()) {
  if (a.guidance === undefined) return applyNote(p, a, now)
  const finding = checkGuidance(p, a)
  // The saved text and its revision stay unchanged. Removing the reviewed
  // suggestion invalidates a second approval or decline even at that revision.
  if (a.guidance.decline) {
    delete finding.suggestedGuidance
    return { note: finding, event: 'Declined a suggested rule' }
  }
  const result = applyNote(p, a, now)
  const { id, at, revision = 1 } = finding
  result.note.guidanceSource = { id, at, revision }
  delete finding.suggestedGuidance
  const origin = 'From finding ' + id + ' · v' + revision + '.'
  return { ...result, detail: [origin, result.detail].filter(Boolean).join(' ') }
}

function applyNote(p, a, now) {
  const remove = a.type === 'deleteNote'
  if (!remove && (typeof a.text !== 'string' || !a.text.trim())) throw new Error('Note is required')
  if (a.id === undefined) {
    if (remove || a.expectedRevision !== undefined) throw new Error('Note not found')
    if (p.notes.some((n) => n.id === a.key)) throw new Error('Note already exists')
    const note = { id: a.key, at: now, revision: 1, text: a.text.trim() }
    attachSource(p, a, note)
    if (a.decision === true) note.decision = true
    p.notes.unshift(note)
    return { note, event: note.decision ? 'Recorded a decision' : 'Saved a note' }
  }
  const matches = p.notes.filter((item) => item.id === a.id)
  if (matches.length !== 1) throw new Error('Note not found')
  const [note] = matches
  if (note.withdrawn) throw new Error('This decision has been withdrawn.')
  // A legacy or agent-created finding has no stored revision until first edit.
  const revision = note.revision === undefined ? 1 : note.revision
  if (!Number.isSafeInteger(revision) || revision < 1 || a.expectedRevision !== revision)
    throw new Error(
      `This ${note.decision ? 'decision' : 'finding'} changed. Reopen it to review the latest version.`,
    )
  if (a.expectedSuggestion !== note.suggestedGuidance)
    throw new Error('The suggestion changed. Reopen the finding before editing.')
  if (!remove && a.text.trim() === note.text) return { note }
  if ((note.decision || !remove) && !Number.isSafeInteger(revision + 1))
    throw new Error('Note revision limit reached.')
  if (!note.decision) {
    delete note.suggestedGuidance
    if (remove) p.notes = p.notes.filter((item) => item !== note)
    else Object.assign(note, { text: a.text.trim(), revision: revision + 1, updatedAt: now })
    return { note, event: remove ? 'Removed note' : 'Updated note' }
  }
  note.history ??= []
  note.history.push({
    revision,
    text: note.text,
    at: note.updatedAt ?? note.at,
    ...(note.guidanceSource && { guidanceSource: note.guidanceSource }),
  })
  delete note.guidanceSource
  note.revision = revision + 1
  note.updatedAt = now
  if (remove) note.withdrawn = true
  else note.text = a.text.trim()
  const affected = affectedTasks(p, note.id)
  const detail = affected.length
    ? affected.length +
      (affected.length === 1 ? ' assignment references' : ' assignments reference') +
      ' an earlier version.'
    : undefined
  return { note, event: remove ? 'Withdrew decision' : 'Updated decision to v' + note.revision, detail }
}

// Keep full histories out of the agent prompt. A pin can point to a decision
// outside the usual window of recent decisions.
export function pinnedDecisions(p, t) {
  return t.decisionRefs.map(({ id, revision }) => ({
    id,
    revision,
    text: p.notes.find((note) => note.id === id && note.decision && !note.withdrawn)?.text,
  }))
}

// Derived issues flag the affected task without preventing an agent from
// working on its other assignments. They disappear when all pins are current.
export function decisionAlerts(p) {
  const alerts = []
  for (const t of p.tasks) {
    if (!t.decisionRefs?.length || !['waiting', 'working', 'queued'].includes(t.status)) continue
    const reason = decisionWaitReason(p, t)
    if (!reason) continue
    const at = Math.max(
      t.at,
      ...t.decisionRefs.map(({ id }) => p.notes.find((n) => n.id === id)?.updatedAt || 0),
    )
    alerts.push({
      id: 'decision-change:' + t.id,
      at,
      worker: t.worker,
      task: t.id,
      kind: 'decision change',
      title: 'Review the decision for “' + t.title.slice(0, 100) + '”',
      reason:
        reason + (t.status === 'working' ? ' The current turn can finish. Its result requires review.' : ''),
    })
  }
  return alerts
}

// Even if a decision changes after the review was opened, an earlier approval
// must not silently release downstream work against an unseen new version.
export function reviewChanges(p, t) {
  return decisionBlocks(p, t).map(({ id, currentRevision }) => ({ id, revision: currentRevision ?? 0 }))
}

export function checkReview(p, t, seen) {
  const changed = reviewChanges(p, t)
  if (!changed.length) return
  if (
    !Array.isArray(seen) ||
    changed.length !== seen.length ||
    changed.some(({ id, revision }, index) => id !== seen[index]?.id || revision !== seen[index]?.revision)
  )
    throw new Error('A required decision changed. Review the result and updated decisions again.')
}

// The client confirms versions only. Rebuild every field from the same
// server state so later edits cannot change what was accepted at review.
export function reviewReceipt(p, t, seen) {
  checkReview(p, t, seen)
  const changes = new Map(decisionBlocks(p, t).map((change) => [change.id, change]))
  const decisions = (t.decisionRefs ?? []).map(({ id, revision }) => {
    const change = changes.get(id)
    const reason = change?.reason ?? 'current'
    const entry = { id, pinnedRevision: revision, reason }
    if (reason !== 'missing') entry.currentRevision = change?.currentRevision ?? revision
    return entry
  })
  const receipt = { at: Date.now(), decisions }
  // Older reviews and examples may have no recorded turn. Never infer a
  // result from an earlier attempt or the current state of a checkout.
  const last = t.attempts?.at(-1)
  if (last?.status === 'completed' && last.worker === t.worker && last.id) {
    receipt.attempt = last.id
    if (last.after?.revision) receipt.revision = last.after.revision
  }
  return receipt
}

export const decisionContinuation =
  'Resume after the developer response. Follow the required project decisions.'

// Older builds copied the answer into a saved prompt. Reconnect it to the
// actual question and decision before the first scheduler pass. A deleted or
// ambiguous source must not silently turn into permission to proceed.
export function migrateDecisionPrompts(p) {
  const prefix = 'Developer decision: '
  let changed = false
  for (const t of p.tasks) {
    if (['completed', 'cancelled'].includes(t.status) || !t.continuation?.startsWith(prefix)) continue
    const answer = t.continuation.slice(prefix.length)
    const question = p.issues.find(
      (i) => i.kind === 'question' && i.task === t.id && !i.peerQuestion && i.closed === answer,
    )
    const matches = question
      ? p.notes.filter(
          (n) => n.decision && (n.issue === question.id || n.sources?.some((s) => s.issue === question.id)),
        )
      : []
    const note = matches.length === 1 ? matches[0] : undefined
    // A pre-versioning edit changed the note in place. Reconstruct v1 from
    // the original source, leaving the corrected text at v2 for review.
    if (note && note.revision === undefined && note.text !== decisionText(question.title, answer)) {
      note.history = [{ revision: 1, text: decisionText(question.title, answer), at: note.at }]
      note.revision = 2
    }
    const id = note?.id || 'missing-answer:' + (question?.id || t.id)
    t.decisionRefs ??= []
    if (!t.decisionRefs.some((ref) => ref.id === id)) t.decisionRefs.push({ id, revision: 1 })
    t.continuation = decisionContinuation
    changed = true
  }
  return changed
}
