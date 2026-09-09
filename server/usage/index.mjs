import { charge, ledger, limitsOf, runCharge, turnSlots, usageWaits, workerKey } from './budget.mjs'
import { missionSnapshot } from './missions.mjs'
import { recordTokens, tokenSummary } from './telemetry.mjs'
import { ambiguousTurn, attemptEnded, attemptTokens, bindAttempt, interruptedWorkers } from './attempt.mjs'

export { canStartTurn, tagUsageMessage, usageAction, usageGate } from './budget.mjs'
export { hasUsageLimits } from './missions.mjs'

// Call synchronously just before turn/start, then save before sending. A lost
// response must not make a potentially initiated turn free to retry.
export function usageStarted(p, w, { fresh = false, demoTask, now = Date.now() } = {}) {
  if (p.demo ? demoTask?.status !== 'queued' : !w.run?.key) return false
  const key = workerKey(w)
  if (!p.demo && p.usage?.workers[key]?.key === w.run.key) return false
  const { root, peer } = p.demo ? charge(p, demoTask) : runCharge(p, w.run)
  if (!root) throw new Error('A turn requires a task or delivery.')
  const usage = ledger(p)
  usage.since ??= now
  delete usage.waits[key]
  const bucket = (usage.roots[root] ??= { turns: 0, peer: 0, total: 0 })
  bucket.total++
  bucket.turns++
  if (peer) bucket.peer++
  const worker = (usage.workers[key] ??= { turns: 0, elapsedMs: 0, meter: {} })
  worker.turns++
  if (!p.demo) {
    worker.key = w.run.key
    worker.startedAt = now
    worker.observedAt = now
    worker.meter.fresh = fresh && worker.turns === 1
    bindAttempt(worker, w)
    delete worker.lastTurn
  }
  return true
}

// A reservation can still be paused or fail before dispatch. Accept late
// updates for the last confirmed turn until the next start is charged.
export function usageEvent(p, w, packet, now = Date.now()) {
  if (!w || p?.demo || packet?.method !== 'thread/tokenUsage/updated') return false
  const worker = p?.usage?.workers[workerKey(w)]
  const q = packet.params
  if (!worker || !q?.turnId || q.threadId !== w.codex) return false
  const turn = w.run && worker.key === w.run.key ? w.run.turn : worker.lastTurn
  if (q.turnId !== turn || ambiguousTurn(worker, w, turn)) return false
  const updated = attemptTokens(p, w, worker, packet)
  if (!recordTokens(worker.meter, packet) && !updated) return false
  if (worker.startedAt != null) worker.observedAt = now
  return true
}

// Pass null when recovering a persisted run after restart. Do not include
// downtime when there is no reliable end timestamp.
export function usageEnded(p, w, now = Date.now()) {
  const worker = p.usage?.workers[workerKey(w)]
  if (worker?.startedAt == null || worker.key !== w.run?.key) return false
  attemptEnded(p, w, worker, now)
  worker.elapsedMs += Math.max(0, (now ?? worker.observedAt) - worker.startedAt)
  worker.lastTurn = w.run.turn
  delete worker.startedAt
  delete worker.observedAt
  return true
}

export function usageSnapshot(p) {
  const slots = turnSlots(p)
  const interrupted = interruptedWorkers(p)
  return {
    since: p.usage?.since,
    limits: { ...limitsOf(p) },
    limitRevision: p.usage?.limitRevision ?? 0,
    ...(p.usage?.ceilings && { ceilings: { ...p.usage.ceilings } }),
    missions: missionSnapshot(p),
    workers: p.workers.map((w) => {
      const worker = p.usage?.workers[workerKey(w)]
      return {
        worker: w.id,
        active: slots.active.has(w),
        turns: worker?.turns ?? 0,
        elapsedMs: worker?.elapsedMs ?? 0,
        startedAt: worker?.startedAt,
        ...(!p.demo && tokenSummary(worker?.meter, worker?.turns, interrupted.has(w.id))),
      }
    }),
    roots: Object.entries(p.usage?.roots ?? {})
      .reverse()
      .map(([root, counts]) => ({
        root,
        ...counts,
        ...(root.startsWith('task:') ? { task: root.slice(5) } : { message: root.slice(8) }),
      })),
    waits: usageWaits(p, slots),
  }
}
