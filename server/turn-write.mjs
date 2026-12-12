import { reserveDeferred } from './deferred-messages.mjs'
import { runCharge, workerKey } from './usage/budget.mjs'
import { usageStarted } from './usage/index.mjs'

export class DispatchWriteError extends Error {}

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
  try {
    if (submission) {
      const { attempt, deferred, fresh } = submission
      p.usage = chargeLedger(p, w)
      usageStarted(p, w, { fresh })
      reserveDeferred(attempt, deferred)
    }
    c.persist(p)
  } catch (cause) {
    if (submission) {
      p.usage = previous
      delete submission.attempt.deferred
      for (const m of submission.deferred) delete m.attempt
    }
    throw new DispatchWriteError(
      'Relay could not save this turn before sending it to Codex. Check local storage and resume.',
      { cause },
    )
  }
  c.changed()
}
