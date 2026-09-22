import { requireAssignmentVersion } from './assignment-version.mjs'
import { identifier } from './attempt-evidence.mjs'
import { moveBriefWaitReason } from './move-brief-gate.mjs'
import { briefReceipt } from './project-brief.mjs'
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
  check(
    ['waiting', 'queued'].includes(t.status) &&
      w.run?.task !== t.id &&
      note?.worker === w.id &&
      identifier(note.attempt) &&
      note.holdForBrief === true &&
      note.previewMatched === true &&
      moveBriefWaitReason(p, t),
    changed,
  )
  checkMoveBrief(p, a.brief)
  // Rebuild from the project, never copy client text or replace the
  // original move receipt. A second change will require a fresh review.
  const confirmedBrief = briefReceipt(p)
  const result = writeQueue(c, p, a, (draft, log) => {
    const row = draft.tasks.find((task) => task.id === t.id)
    row.moveNote = { ...note, confirmedBrief }
    log(w.id, 'task', 'Confirmed shared guidance for “' + t.title.slice(0, 100) + '”', t.id)
    return t.id
  })
  c.pump(p)
  return result
}
