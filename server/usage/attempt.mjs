import { recordTokens } from './telemetry.mjs'

// Start inside the draft ledger. A failed pre-dispatch save rolls this back
// with the charge, without touching an attempt that never reached Codex.
export function bindAttempt(worker, w) {
  const { task, delivery } = w.run
  const { sample, fresh, attempt } = worker.meter
  // The last confirmed turn can differ from the last metered turn.
  // Neither ID can establish a new reading on the same thread.
  const prior = []
  if (worker.lastTurn && (!attempt || attempt.thread === w.codex)) prior.push(worker.lastTurn)
  if (sample && sample.threadId === w.codex && !prior.includes(sample.turnId)) prior.push(sample.turnId)
  worker.meter.attempt = {
    thread: w.codex,
    ...(task ? { task } : { delivery }),
    prior,
    // Reuse the prior watermark, never the worker's lifetime tokens, gaps
    // or pending readings. Keep just one such counter per worker.
    reading: sample ? { sample } : { fresh },
  }
}

export function ambiguousTurn(worker, w, turn) {
  const ref = worker.meter?.attempt
  return ref && (ref.thread !== w.codex || !Array.isArray(ref.prior) || ref.prior.includes(turn))
}

function unique(rows, id) {
  const matches = rows?.filter((row) => row.id === id)
  if (matches?.length === 1) return matches[0]
}

function target(p, w, worker, turn) {
  const ref = worker.meter?.attempt
  if (!ref || !ref.thread || typeof turn !== 'string' || !turn.trim() || ambiguousTurn(worker, w, turn))
    return
  // A final reading can arrive after the assignment was moved or retried.
  // The attempt's original worker and turn are authoritative.
  if (unique(p.workers, w.id) !== w) return
  const parent = ref.task ? unique(p.tasks, ref.task) : unique(p.messages, ref.delivery)
  const attempt = unique(parent?.attempts, worker.key)
  if (attempt?.worker === w.id && attempt.turn === turn) return attempt
}

export function attemptTokens(p, w, worker, packet) {
  const attempt = target(p, w, worker, packet.params.turnId)
  if (!attempt) return false
  const { reading } = worker.meter.attempt
  if (!reading || !recordTokens(reading, packet)) return false
  if (reading.tokens !== undefined) {
    const meter = (attempt.meter ??= {})
    meter.tokens = reading.tokens
    if (reading.breakdown) meter.breakdown = reading.breakdown
    meter.partial = !!(reading.partial || reading.pending || meter.timePartial)
  }
  return true
}

export function attemptEnded(p, w, worker, now) {
  // A crash or loss of contact provides no reliable terminal observation.
  // A late cumulative reading can add tokens but cannot prove it was final.
  // Keep the gap even if the attempt is unavailable or later pruned.
  const partial = now == null || !w.run.finishing
  if (partial && worker.meter) worker.meter.timePartial = true
  const attempt = target(p, w, worker, w.run.turn)
  if (!attempt) return
  const meter = (attempt.meter ??= {})
  const end = partial ? worker.observedAt : now
  const ms = end - worker.startedAt
  if (Number.isSafeInteger(ms) && ms >= 0 && (!partial || ms > 0)) meter.elapsedMs = ms
  if (partial) {
    meter.timePartial = true
    if (meter.tokens !== undefined) meter.partial = true
  }
}

// Earlier ledgers recorded a lost terminal observation on the attempt only.
// Reconcile by original worker, never by the assignment's current owner.
export function interruptedWorkers(p) {
  const ids = new Set()
  if (!p.usage || p.demo) return ids
  for (const records of [p.tasks, p.messages]) {
    for (const record of records) {
      for (const attempt of record.attempts ?? []) {
        if (attempt.turn && attempt.meter?.timePartial) ids.add(attempt.worker)
      }
    }
  }
  return ids
}
