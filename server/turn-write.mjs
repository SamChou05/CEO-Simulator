import { isDeepStrictEqual } from 'node:util'
import { assignmentVersion } from './assignment-version.mjs'
import { matchesDeferredChoice, reserveDeferred } from './deferred-messages.mjs'
import { pendingResultBrief } from './move-brief-gate.mjs'
import { pendingMoveNote } from './move-note.mjs'
import { validResultFilter } from './result-filter.mjs'
import { moveSubmission } from './recovery/move-submission.mjs'
import { revisionBinding } from './recovery/revision.mjs'
import { requestDigest } from './request-digest.mjs'
import { runCharge, workerKey } from './usage/budget.mjs'
import { usageStarted } from './usage/index.mjs'

// Only these entries can change on a start. Keep the prior ledger intact
// until SQLite has committed the reservation, including the previous meter
// that may still receive a late token update.
function chargeLedger(p, w) {
  if (!p.usage) return
  const { roots, workers, waits } = p.usage
  const { root } = runCharge(p, w.run)
  const key = workerKey(w)
  const worker = workers[key]
  const draft = { ...p.usage, roots: { ...roots }, workers: { ...workers }, waits: { ...waits } }
  if (roots[root]) draft.roots[root] = { ...roots[root] }
  if (worker) draft.workers[key] = { ...worker, meter: { ...worker.meter } }
  return draft
}

export function dispatchChoice(task, w, attempt) {
  const ordinary = !w.run.delivery && !attempt.planning
  if (task?.resultFilter !== undefined) {
    const filter = task.resultFilter
    if (
      !ordinary ||
      task.moveNote !== undefined ||
      !validResultFilter(task, filter) ||
      filter.worker !== w.id ||
      task.worker !== w.id ||
      attempt.worker !== w.id
    )
      throw new Error('The destination message selection no longer matches this assignment.')
    return filter
  }
  return ordinary && task?.moveNote?.worker === w.id ? task.moveNote : undefined
}

// Both writes happen before turn/start. Failures here are certain non-delivery.
// Once committed, even a transport exception must retain the charge.
export function saveDispatch(c, p, w, submission) {
  const previous = p.usage
  const consumed = []
  try {
    if (submission) {
      const { attempt, deferred, fresh, skippedDeferred } = submission
      p.usage = chargeLedger(p, w)
      usageStarted(p, w, { fresh })
      reserveDeferred(attempt, deferred)
      // After interruption the same task can be edited in place. Only a
      // dispatch-time binding can prove which assignment Codex received.
      const task = w.run.task && !w.run.delivery && p.tasks.find((t) => t.id === w.run.task)
      if (!matchesDeferredChoice(dispatchChoice(task, w, attempt), skippedDeferred, attempt.deferred))
        throw new Error('The queued message selection changed before dispatch.')
      const guard = task?.resultBrief
      if (
        guard !== undefined &&
        (attempt.planning ||
          !pendingResultBrief(task) ||
          guard.worker !== w.id ||
          attempt.worker !== w.id ||
          !isDeepStrictEqual(guard.confirmedBrief ?? guard.atReview, attempt.brief))
      )
        throw new Error('The destination guidance no longer matches this assignment.')
      // Commit consumption with the attempt. A failed bind leaves the note
      // pending. A lost turn/start reply must never cause automatic replay.
      const queued = task?.moveNote
      if (queued) {
        if (task.moveNote.worker !== w.id) throw new Error('The continuation note targets a different agent.')
        // Consume even a dormant omission, but keep the complete selection
        // for rollback if the reservation cannot be persisted.
        consumed.push({ task, field: 'moveNote', original: task.moveNote })
        const note = pendingMoveNote(task)
        if (note) attempt.moveNote = note
        delete task.moveNote
      }
      // Both destination choices can apply to the same first submission.
      if (task?.resultFilter || guard) {
        for (const field of ['resultFilter', 'resultBrief']) {
          if (!task[field]) continue
          consumed.push({ task, field, original: task[field] })
          attempt[field] = task[field]
          delete task[field]
        }
      }
      if (skippedDeferred !== undefined) attempt.skippedDeferred = skippedDeferred
      if (
        task &&
        !w.run.modelTeam &&
        w.provider !== 'claude' &&
        w.codex &&
        !attempt.planning &&
        !attempt.deferred
      ) {
        attempt.recovery = { thread: w.codex, task: task.id, version: assignmentVersion(task) }
        // A dropped omission can leave identical text. Only bind a plain
        // note supplied as such, never a simplified dispatch projection.
        if (queued && queued === attempt.moveNote) {
          const proof = moveSubmission(p, task, w, attempt)
          if (proof) attempt.recovery.moveSubmission = proof
        }
        const revision = revisionBinding(p, task, attempt)
        if (revision) attempt.recovery.revision = revision.digest
        if (skippedDeferred !== undefined) attempt.recovery.skippedDeferred = skippedDeferred
        if (attempt.resultFilter) attempt.recovery.resultFilter = requestDigest(attempt.resultFilter)
        if (attempt.resultBrief) attempt.recovery.resultBrief = requestDigest(attempt.resultBrief)
        if (attempt.moveNote?.onlyDeferred)
          attempt.recovery.onlyDeferred = requestDigest(attempt.moveNote.onlyDeferred)
        // The user prompt names only the count. Bind the exact selection
        // locally so a different subset of the same size can't reconcile.
        if (attempt.moveNote?.omitResults)
          attempt.recovery.omissions = requestDigest(attempt.moveNote.omitResults)
      }
    }
    c.persist(p)
  } catch (cause) {
    if (submission) {
      p.usage = previous
      for (const { task, field, original } of consumed) {
        task[field] = original
        delete submission.attempt[field]
      }
      delete submission.attempt.recovery
      delete submission.attempt.skippedDeferred
      delete submission.attempt.deferred
      for (const m of submission.deferred) delete m.attempt
    }
    throw new Error(
      'Relay could not save this turn before sending it to Codex. Check local storage and resume.',
      { cause },
    )
  }
  c.changed()
}
