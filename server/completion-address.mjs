import { accountId, attemptAccount, profileConflict } from './accounts/routing.mjs'
import { identifier } from './attempt-evidence.mjs'
import { uniqueWorker } from './worker-location.mjs'

export function completionEndpoints(from, to) {
  return [from, to].map((w) => [w.id, w.name, w.role, w.accountId ?? 'default'])
}

// An automatic delivery requires the same two Codex profiles that were
// reviewed when saving the rule. Never infer Default for a missing binding.
export function ruleAccount(worker) {
  if (
    !worker ||
    worker.threadAccountMismatch ||
    profileConflict(worker) ||
    (worker.provider ?? 'codex') !== 'codex'
  )
    return
  return accountId(worker)
}

export function ruleAccountsMatch(rule, from, to) {
  return (
    !!rule.fromAccount &&
    !!rule.toAccount &&
    rule.fromAccount === ruleAccount(from) &&
    rule.toAccount === ruleAccount(to)
  )
}

// Any explicit override replaces all standing rules. A corrupt or revoked
// choice cannot quietly disclose the report through a different connection.
export function completionCandidates(p, task) {
  const choice = task.completionUpdate
  if (choice === undefined) return Array.isArray(p.completionRules) ? p.completionRules : []
  return choice?.mode === 'once' ? [choice] : []
}

// A restored review or turn may no longer identify the same report, task or
// author. Keep the local decision, but never forward unverified work to a peer.
export function mayShareResult(p, task, worker, result, log) {
  const rules = completionCandidates(p, task)
  if (!rules.length) return false
  const attempt = task.attempts?.at(-1)
  if (
    task.worker === worker.id &&
    task.result === result &&
    p.workers.includes(worker) &&
    p.tasks.includes(task) &&
    (attempt?.status !== 'completed' || attemptAccount(attempt, worker))
  )
    return true
  if (rules.some((rule) => rule && rule.from === task.worker && !rule.paused))
    log(task.worker, 'task', 'Skipped automatic update', task.id, 'The report or its author changed.')
  return false
}

// Only completion updates persist these bindings. Losing the origin on disk
// must never downgrade an automatic report to an unbound manual message.
export function automaticUpdate(message) {
  return (
    message.completionRule !== undefined ||
    message.fromAccount !== undefined ||
    message.toAccount !== undefined ||
    message.oneTime !== undefined ||
    message.separateDeliveryAt !== undefined
  )
}

// A completed assignment retains its exact one-time choice. A standing
// rule may since have changed or been removed, so never infer either
// address from the current list of rules.
function matchesChoice(m, source) {
  const choice = source?.completionUpdate
  if (m.oneTime === undefined && choice === undefined) return true
  return (
    m.oneTime === true &&
    identifier(m.task) &&
    source?.status === 'completed' &&
    source.worker === m.from &&
    choice?.mode === 'once' &&
    choice.id === m.completionRule &&
    choice.from === m.from &&
    choice.to === m.to &&
    choice.fromAccount === m.fromAccount &&
    choice.toAccount === m.toAccount
  )
}

// Index at most once per queue or snapshot. Paused queue previews already
// have the full source index, even when viewing one recipient's tasks.
export function automaticDeliveryCheck(p, mismatch, sources) {
  return (m) => {
    if (!automaticUpdate(m)) return true
    if (!identifier(m.completionRule) || m.from === m.to) return false
    if (!sources) {
      sources = new Map()
      for (const t of p.tasks ?? []) sources.set(t.id, sources.has(t.id) ? undefined : t)
    }
    if (!matchesChoice(m, sources.get(m.task))) return false
    const from = uniqueWorker(p, m.from)
    const to = uniqueWorker(p, m.to)
    return ruleAccountsMatch(m, from, to) && !mismatch?.(from) && !mismatch?.(to)
  }
}

export function automaticDeliveryMatches(p, message, mismatch) {
  return automaticDeliveryCheck(p, mismatch)(message)
}
