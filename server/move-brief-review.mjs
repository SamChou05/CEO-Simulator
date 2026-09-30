import { threadAccountMismatch } from './accounts/routing.mjs'
import { requireAssignmentVersion } from './assignment-version.mjs'
import { identifier } from './attempt-evidence.mjs'
import { groupReviewSources, guidanceField, maxGuidanceGroup } from './guidance-group.mjs'
import { moveBriefWaitReason, sameGuidance } from './move-brief-gate.mjs'
import { briefReceipt } from './project-brief.mjs'
import { validResultBrief } from './result-brief.mjs'
import { writeQueue } from './queue-write.mjs'
import { checkMoveBrief, moveIssue } from './stop.mjs'
import { check } from './validation.mjs'

const envelope = ['project', 'key', 'type', 'brief']
const target = ['worker', 'task', 'expectedAssignmentVersion', 'expectedOwner']
const fields = new Set([...envelope, ...target])
const changed = 'The handoff changed. Reopen the assignment and review its current guidance.'
const regroup = 'The selected handoffs changed. Review the tasks and current guidance again.'

function reviewTarget(c, p, item) {
  check(identifier(item.worker) && identifier(item.task), changed)
  const [t, duplicate] = p.tasks.filter((row) => row.id === item.task)
  check(t && !duplicate && item.worker === t.worker && item.expectedOwner, changed)
  requireAssignmentVersion(t, item)
  const problem = moveIssue(c, p, item.worker, item.expectedOwner)
  if (problem) throw new Error(problem)
  const w = p.workers.find((row) => row.id === t.worker)
  const field = guidanceField(t)
  check(
    field && ['waiting', 'queued'].includes(t.status) && w.run?.task !== t.id && moveBriefWaitReason(p, t),
    changed,
  )
  return { t, w, field }
}

function confirm(c, p, a, targets) {
  checkMoveBrief(
    p,
    a.brief,
    'Shared context changed. Review the latest brief and decisions before confirming.',
  )
  // Rebuild from the project, never copy client text or replace the
  // original receipt. A second change will require a fresh review.
  const confirmedBrief = briefReceipt(p)
  const updates = targets.map(({ t, field }) => {
    const updated = { ...t[field], confirmedBrief }
    if (field === 'resultBrief') check(validResultBrief(t, updated), changed)
    return { t, field, updated }
  })
  const result = writeQueue(c, p, a, (draft, log) => {
    const ids = updates.map(({ t, field, updated }) => {
      const row = draft.tasks.find((task) => task.id === t.id)
      row[field] = updated
      log(t.worker, 'task', 'Confirmed shared guidance for “' + t.title.slice(0, 100) + '”', t.id)
      return t.id
    })
    return ids.length === 1 ? ids[0] : ids
  })
  c.pump(p)
  return result
}

export function confirmMoveBrief(c, p, a) {
  check(!p.demo && Object.keys(a).every((key) => fields.has(key)), changed)
  return confirm(c, p, a, [reviewTarget(c, p, a)])
}

function exact(value, keys) {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

export function confirmMoveBriefs(c, p, a) {
  check(
    exact(a, [...envelope, 'items']) &&
      a.project === p.id &&
      identifier(a.key) &&
      !c.runtimeWrites.hold(p) &&
      Array.isArray(a.items) &&
      a.items.length >= 2 &&
      a.items.length <= maxGuidanceGroup,
    regroup,
  )
  const priorFor = groupReviewSources(p)
  const selected = new Set()
  let source
  const targets = Array.from(a.items, (item) => {
    check(exact(item, target) && !selected.has(item.task), regroup)
    selected.add(item.task)
    const row = reviewTarget(c, p, item)
    const prior = priorFor(row.t)
    check(
      prior && !threadAccountMismatch(c.client, row.w) && (!source || sameGuidance(source, prior)),
      regroup,
    )
    source ??= prior
    return row
  })
  return confirm(c, p, a, targets)
}
