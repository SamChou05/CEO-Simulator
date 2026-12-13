import { identifier } from './attempt-evidence.mjs'
import { pendingResultBrief, sameGuidance } from './move-brief-gate.mjs'
import { canLeaveQueued } from './move-note.mjs'
import { briefReceipt } from './project-brief.mjs'
import { validGuidanceReceipt } from './result-brief.mjs'

export const maxGuidanceGroup = 25

// Common to single and grouped reviews. A result handoff has no local
// source attempt. A move must have matched its original preview.
export function guidanceField(task) {
  if (task.resultBrief !== undefined) return pendingResultBrief(task) ? 'resultBrief' : undefined
  const note = task.moveNote
  if (
    note?.worker === task.worker &&
    identifier(note.attempt) &&
    note.holdForBrief === true &&
    note.previewMatched === true
  )
    return 'moveNote'
}

// A failed bind can follow the move. A submitted turn consumes the
// choice even when its acknowledgement was lost.
function failedBind(a, worker) {
  return (
    identifier(a?.id) &&
    a.worker === worker &&
    ['failed', 'interrupted'].includes(a.status) &&
    !a.planning &&
    a.turn === undefined &&
    a.moveNote === undefined &&
    a.resultBrief === undefined &&
    a.resultFilter === undefined &&
    a.deferred === undefined &&
    a.skippedDeferred === undefined &&
    a.deliveries === undefined &&
    a.recovery === undefined
  )
}

function pendingMove(task, owners, uniqueAttempt) {
  const attempts = task.attempts
  if (!Array.isArray(attempts)) return false
  const id = task.moveNote.attempt
  const index = attempts.findIndex((a) => a?.id === id)
  const source = attempts[index]
  if (
    !identifier(source?.worker) ||
    source.worker === task.worker ||
    source.planning ||
    !['failed', 'interrupted'].includes(source.status) ||
    !attempts.at(-1) ||
    !canLeaveQueued(task) ||
    !owners.get(source.worker) ||
    !uniqueAttempt(id)
  )
    return false
  return attempts.slice(index + 1).every((a) => failedBind(a, task.worker))
}

// The shared comparison must make sense for every selected task, including
// when a decision leaves the recent window or the order alone changes.
function precedes(before, after) {
  return (
    before.revision <= after.revision &&
    before.decisions.every((ref) => {
      const next = after.decisions.find((d) => d.id === ref.id)
      return !next || ref.revision <= next.revision
    })
  )
}

function uniqueRows(rows) {
  const index = new Map()
  for (const row of rows) {
    if (row?.id) index.set(row.id, index.has(row.id) ? null : row)
  }
  return index
}

// Only moved assignments need proof of a unique local source. Scan even
// historical rows, but only once per review and never on a result-only path.
function attemptIndex(p) {
  const counts = new Map()
  for (const rows of [p.tasks, p.messages ?? []]) {
    for (const row of rows) {
      if (row?.attempts == null) continue
      if (!Array.isArray(row.attempts)) return new Map()
      for (const a of row.attempts) {
        if (a?.id) counts.set(a.id, (counts.get(a.id) ?? 0) + 1)
      }
    }
  }
  return counts
}

/**
 * A lookup lives for one render or one synchronous confirmation. Never
 * reuse indexes across snapshots or after a change to the queue.
 * @param {import('../src/types').Project} p
 * @returns {(task:import('../src/types').Task) => import('../src/types').BriefReceipt | undefined}
 */
export function groupReviewSources(p) {
  const unavailable = () => undefined
  if (
    !identifier(p?.id) ||
    p.demo ||
    p.activityStale ||
    p.storageHold ||
    !Array.isArray(p.tasks) ||
    !Array.isArray(p.workers) ||
    (p.messages != null && !Array.isArray(p.messages)) ||
    !p.brief ||
    typeof p.brief !== 'object' ||
    Array.isArray(p.brief) ||
    [p.brief.goals, p.brief.constraints, p.brief.conventions].some(
      (v) => v !== undefined && typeof v !== 'string',
    ) ||
    !Array.isArray(p.notes) ||
    p.notes.some((n) => !n)
  )
    return unavailable
  const current = briefReceipt(p)
  if (!validGuidanceReceipt(current)) return unavailable
  const tasks = uniqueRows(p.tasks)
  const owners = uniqueRows(p.workers)
  const running = new Set(p.workers.map((w) => w?.run?.task))
  let attempts
  const uniqueAttempt = (id) => (attempts ??= attemptIndex(p)).get(id) === 1

  return (task) => {
    if (
      !identifier(task?.id) ||
      tasks.get(task.id) !== task ||
      !identifier(task.worker) ||
      task.planOnly ||
      task.proposal ||
      running.has(task.id) ||
      !['waiting', 'queued'].includes(task.status) ||
      (task.decisionRefs !== undefined && (!Array.isArray(task.decisionRefs) || task.decisionRefs.length))
    )
      return
    const owner = owners.get(task.worker)
    if (!owner || owner.archived || owner.threadAccountMismatch) return
    const field = guidanceField(task)
    if (!field) return
    if (
      field === 'resultBrief'
        ? task.handoff?.source?.project === p.id ||
          !(task.attempts ?? []).every((a) => failedBind(a, task.worker))
        : !pendingMove(task, owners, uniqueAttempt)
    )
      return
    const original = field === 'resultBrief' ? task.resultBrief.atReview : task.moveNote.atMove
    const { confirmedBrief = original } = task[field]
    if (
      validGuidanceReceipt(original) &&
      validGuidanceReceipt(confirmedBrief) &&
      precedes(original, confirmedBrief) &&
      precedes(original, current) &&
      precedes(confirmedBrief, current) &&
      !sameGuidance(confirmedBrief, current)
    )
      return confirmedBrief
  }
}
