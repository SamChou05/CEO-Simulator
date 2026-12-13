import { attemptAccount } from '../../server/accounts/routing.mjs'
import { identifier, timestamp } from '../../server/attempt-evidence.mjs'
import { attemptReceipts } from '../deferredAttachments'
import type { Log, Project } from '../types'

// A start records a Relay attempt, not the task's final outcome. Index once
// per displayed project. Older events can outlive the recent snapshot.
export function startedRuns(p: Project) {
  const receipts = attemptReceipts(p)
  const other = new Set(p.messages.map((m) => m.id))
  for (const issue of p.issues) other.add(issue.id)
  const recent = new Map<string, Log | undefined>()
  const claims = new Map<string, string | undefined>()
  for (const e of p.events ?? []) {
    recent.set(e.id, recent.has(e.id) ? undefined : e)
    if (e.startedAttempt) claims.set(e.startedAttempt, claims.has(e.startedAttempt) ? undefined : e.id)
  }
  // confirmed() indexes turns per account. A second claim on a different
  // account is safe only if its historical owner corroborates that binding.
  const uncertain = new Set<string>()
  for (const records of [p.tasks, p.messages]) {
    for (const row of records) {
      if (!Array.isArray(row.attempts)) continue
      for (const a of row.attempts) {
        if (!a?.turn) continue
        const owner = receipts.worker(a.worker)
        if (
          !identifier(a.id) ||
          !identifier(a.worker) ||
          !attemptAccount(a, owner) ||
          (a.provider ?? 'codex') !== (owner?.provider ?? 'codex')
        )
          uncertain.add(a.turn)
      }
    }
  }
  return (e: Pick<Log, 'id' | 'at' | 'ref' | 'worker' | 'startedAttempt'>) => {
    const key = e.startedAttempt
    if (
      !key ||
      !e.ref ||
      other.has(e.ref) ||
      p.demo ||
      p.activityStale ||
      p.storageHold ||
      !identifier(p.id) ||
      !identifier(e.id) ||
      !timestamp(e.at)
    )
      return
    const live = recent.get(e.id)
    if (
      recent.has(e.id) &&
      (live?.kind !== 'task' ||
        live.startedAttempt !== key ||
        live.ref !== e.ref ||
        live.worker !== e.worker ||
        live.at !== e.at)
    )
      return
    if (claims.has(key) && claims.get(key) !== e.id) return
    const run = receipts.confirmed(key)
    if (!run || run.task.id !== e.ref) return
    const { attempt } = run
    const owner = receipts.worker(attempt.worker)
    const accountId = attemptAccount(attempt, owner)
    if (
      !accountId ||
      !attempt.turn ||
      uncertain.has(attempt.turn) ||
      attempt.worker !== e.worker ||
      e.at < attempt.startedAt ||
      (attempt.endedAt !== undefined && (!timestamp(attempt.endedAt) || e.at > attempt.endedAt))
    )
      return
    return { ...run, expectedRun: { turn: attempt.turn, accountId } }
  }
}
