import { assignmentVersion } from './assignment-version.mjs'
import { matchesDeferredChoice, reserveDeferred } from './deferred-messages.mjs'
import { pendingMoveNote } from './move-note.mjs'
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

// Both writes happen before turn/start. Failures here are certain non-delivery.
// Once committed, even a transport exception must retain the charge.
export function saveDispatch(c, p, w, submission) {
  const previous = p.usage
  let noted
  try {
    if (submission) {
      const { attempt, deferred, fresh, skippedDeferred } = submission
      p.usage = chargeLedger(p, w)
      usageStarted(p, w, { fresh })
      reserveDeferred(attempt, deferred)
      // After interruption the same task can be edited in place. Only a
      // dispatch-time binding can prove which assignment Codex received.
      const task = w.run.task && !w.run.delivery && p.tasks.find((t) => t.id === w.run.task)
      if (!matchesDeferredChoice(task?.moveNote, skippedDeferred, attempt.deferred))
        throw new Error('The queued message selection changed before dispatch.')
      // Commit consumption with the attempt. A failed bind leaves the note
      // pending. A lost turn/start reply must never cause automatic replay.
      if (task?.moveNote) {
        if (task.moveNote.worker !== w.id) throw new Error('The continuation note targets a different agent.')
        // Consume even a dormant omission, but keep the complete selection
        // for rollback if the reservation cannot be persisted.
        noted = { task, original: task.moveNote }
        const note = pendingMoveNote(task)
        if (note) attempt.moveNote = note
        if (skippedDeferred !== undefined) attempt.skippedDeferred = skippedDeferred
        delete task.moveNote
      }
      if (task && w.codex && !attempt.planning && !attempt.deferred) {
        attempt.recovery = { thread: w.codex, task: task.id, version: assignmentVersion(task) }
        if (skippedDeferred !== undefined) attempt.recovery.skippedDeferred = skippedDeferred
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
      if (noted) {
        noted.task.moveNote = noted.original
        delete submission.attempt.moveNote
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
