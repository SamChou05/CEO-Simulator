import { requireAssignmentVersion } from './assignment-version.mjs'
import { identifier } from './attempt-evidence.mjs'
import { moveBriefWaitReason, pendingResultBrief } from './move-brief-gate.mjs'
import { briefReceipt } from './project-brief.mjs'
import { validResultBrief } from './result-brief.mjs'
import { writeQueue } from './queue-write.mjs'
import { checkMoveBrief, moveIssue } from './stop.mjs'
import { check } from './validation.mjs'

const fields = new Set([
  'project',
  'key',
  'type',
  'worker',
  'task',
  'expectedAssignmentVersion',
  'expectedOwner',
  'brief',
])
const changed = 'The handoff changed. Reopen the assignment and review its current guidance.'

export function confirmMoveBrief(c, p, a) {
  check(
    !p.demo && identifier(a.worker) && identifier(a.task) && Object.keys(a).every((key) => fields.has(key)),
    changed,
  )
  const [t, duplicate] = p.tasks.filter((row) => row.id === a.task)
  check(t && !duplicate && a.worker === t.worker && a.expectedOwner, changed)
  requireAssignmentVersion(t, a)
  const problem = moveIssue(c, p, a.worker, a.expectedOwner)
  if (problem) throw new Error(problem)
  const w = p.workers.find((row) => row.id === t.worker)
  const note = t.moveNote
  const field = t.resultBrief !== undefined ? 'resultBrief' : 'moveNote'
  if (field === 'resultBrief') check(pendingResultBrief(t), changed)
  else
    check(
      note?.worker === w.id &&
        identifier(note.attempt) &&
        note.holdForBrief === true &&
        note.previewMatched === true,
      changed,
    )
  check(
    ['waiting', 'queued'].includes(t.status) && w.run?.task !== t.id && moveBriefWaitReason(p, t),
    changed,
  )
  checkMoveBrief(
    p,
    a.brief,
    'Shared context changed. Review the latest brief and decisions before confirming.',
  )
  // Rebuild from the project, never copy client text or replace the
  // original receipt. A second change will require a fresh review.
  const confirmedBrief = briefReceipt(p)
  const updated = { ...t[field], confirmedBrief }
  if (field === 'resultBrief') check(validResultBrief(t, updated), changed)
  const result = writeQueue(c, p, a, (draft, log) => {
    const row = draft.tasks.find((task) => task.id === t.id)
    row[field] = updated
    log(w.id, 'task', 'Confirmed shared guidance for “' + t.title.slice(0, 100) + '”', t.id)
    return t.id
  })
  c.pump(p)
  return result
}
