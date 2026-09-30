import { briefReceipt } from './project-brief.mjs'
import { validResultBrief } from './result-brief.mjs'

// A handoff covers the brief and the ordered window of recent decisions.
// Individual decision requirements remain independent of this one-turn hold.
export function sameGuidance(a, b) {
  return !!(
    Number.isSafeInteger(a?.revision) &&
    a.revision > 0 &&
    a.revision === b?.revision &&
    Array.isArray(a.decisions) &&
    Array.isArray(b.decisions) &&
    a.decisions.length === b.decisions.length &&
    b.decisions.every(
      (d, i) => d?.id && a.decisions[i]?.id === d.id && a.decisions[i].revision === d.revision,
    )
  )
}

// A malformed saved choice must still enter the gate, even when null.
export const hasBriefGuard = (task) => task?.resultBrief !== undefined || !!task?.moveNote?.holdForBrief

export function pendingResultBrief(task) {
  const guard = task.resultBrief
  if (task.moveNote !== undefined || !validResultBrief(task, guard)) return
  // A failed bind may precede the first submission. A reservation with
  // a lost acknowledgement has already consumed the review.
  const attempts = task.attempts ?? []
  if (!Array.isArray(attempts)) return
  for (const attempt of attempts) {
    if (
      attempt?.worker !== guard.worker ||
      attempt.turn ||
      attempt.status === 'completed' ||
      attempt.recovery !== undefined ||
      attempt.resultBrief !== undefined
    )
      return
  }
  return guard
}

export function moveBriefWaitReason(p, task, current) {
  if (!hasBriefGuard(task)) return
  let reviewed
  if (task.resultBrief !== undefined) {
    const guard = pendingResultBrief(task)
    if (!guard) return 'The guidance review no longer matches this result. Check the original handoff.'
    reviewed = guard.confirmedBrief ?? guard.atReview
  } else {
    const note = task.moveNote
    if (note.worker !== task.worker || note.previewMatched !== true)
      return 'The reviewed handoff no longer matches this assignment. Check the recipient before reassigning.'
    reviewed = note.confirmedBrief ?? note.atMove
  }
  if (!sameGuidance(reviewed, current ?? briefReceipt(p)))
    return 'The shared brief or recent decisions changed. Review the current guidance before this agent starts.'
}

// Derive this alongside decision alerts. An ordinary open issue would also
// freeze unrelated queued tasks and direct messages on the same agent.
export function moveBriefAlerts(p) {
  const alerts = []
  let current, changedAt
  for (const t of p.tasks) {
    if (!hasBriefGuard(t) || !['waiting', 'queued'].includes(t.status)) continue
    current ??= briefReceipt(p)
    const reason = moveBriefWaitReason(p, t, current)
    if (!reason) continue
    changedAt ??= p.notes.reduce(
      (at, n) => (n.decision ? Math.max(at, n.updatedAt || n.at || 0) : at),
      p.briefUpdatedAt || 0,
    )
    alerts.push({
      id: 'move-brief:' + t.id,
      at: Math.max(t.at || 0, changedAt),
      task: t.id,
      worker: t.worker,
      kind: 'decision change',
      title: 'Review shared guidance for “' + t.title.slice(0, 100) + '”',
      reason,
    })
  }
  return alerts
}
