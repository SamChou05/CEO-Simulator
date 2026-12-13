import { exactId } from './delegation-deps.mjs'
import { identifier, ownedAttempt, timestamp } from './attempt-evidence.mjs'
import { openPeerIssue, peerExchange, visibleEscalation } from './peer-exchange.mjs'
import { heldByPeerGuard } from './peer-guard.mjs'
import { confirmedStage } from './message-receipt.mjs'
import { passingCheck } from './checks/requirements.mjs'
import { decisionBlocks } from './decision-gates.mjs'
import { workspaceWaits } from './usage/workspace.mjs'
import { cancelledPrerequisite, delegatedWaits } from './delegation-scope.mjs'
import { usageWaits } from './usage/budget.mjs'

const maxSummaryBytes = 16 * 1024
const knownNonterminalTaskStates = new Set([
  'queued',
  'working',
  'blocked',
  'waiting',
  'interrupted',
  'failed',
])

function turnState(run) {
  if (run.finishing) return 'finishing'
  if (run.stop || run.stopIssue || run.checkingStop) return 'stopping'
  return run.turn ? 'active' : 'preparing'
}

// An earlier receipt can survive a retry. Require the current Inbox exchange
// and reject stale links, even if the specialist has since taken other work.
function awaitingUser(p, m, task) {
  if (
    p.demo ||
    p.activityStale ||
    p.storageHold ||
    !identifier(p.id) ||
    (m.createdByUser !== undefined && typeof m.createdByUser !== 'boolean') ||
    m.defer ||
    m.deliveryHold ||
    (!task && (m.task != null || m.senderAttempt !== undefined)) ||
    !identifier(m.attempt) ||
    !timestamp(m.at) ||
    !timestamp(m.receivedAt ?? m.at)
  )
    return false
  const exchange = peerExchange(p, m.id)
  if (!exchange?.issue || !timestamp(exchange.issue.at)) return false
  if (!visibleEscalation(exchange.issue, m, exchange.task, exchange.specialist)) return false
  if (p.messages.some((other) => other.replyTo === m.id)) return false
  if (m.senderAttempt === undefined) return true
  const attempt = exchange.task.attempts.at(-1)
  return (
    timestamp(attempt.startedAt) &&
    attempt.startedAt <= m.at &&
    !!ownedAttempt(p, { task, worker: m.from, attempt: m.senderAttempt, turn: attempt.turn })
  )
}

// Supplement relay_team on demand. Do not copy the graph into every turn,
// or include permission prompts, peer IDs, file contents or decision text.
// The scheduler remains authoritative. These are observations, not grants.
export function teamSignals(p, capacity, available = () => true) {
  const workers = new Map()
  const names = new Set()
  const ambiguous = new Set()
  for (const w of p.workers) {
    if (w.archived || !exactId(w.id) || typeof w.name !== 'string' || !w.name.trim()) continue
    const key = w.name.toLowerCase()
    if (names.has(key)) ambiguous.add(key)
    names.add(key)
    workers.set(w.id, workers.has(w.id) ? null : w)
  }
  const name = (id) => {
    const w = workers.get(id)
    if (w && !ambiguous.has(w.name.toLowerCase()) && w.name.length <= 128) return w.name
  }
  const out = { projectPaused: !!p.paused, threads: [], questions: [], gates: [] }
  // Repeated, user-supplied task IDs can dominate the context even
  // under the row limit. Count serialized bytes and keep IDs whole.
  let remaining = maxSummaryBytes - Buffer.byteLength(JSON.stringify({ ...out, truncated: true }))
  const add = (rows, item) => {
    const length = Buffer.byteLength(JSON.stringify(item)) + Number(rows.length > 0)
    if (rows.length >= 32 || length > remaining) {
      out.truncated = true
      return false
    }
    remaining -= length
    rows.push(item)
    return true
  }
  const issues = new Set()
  // Only open escalation candidates need the full exchange lookup.
  let escalations
  for (const i of p.issues) {
    if (i.closed) continue
    issues.add(i.worker)
    if (openPeerIssue(i) && i.message) (escalations ??= new Set()).add(i.message)
  }
  // Keep assignment attribution conservative. Duplicate IDs are ambiguous,
  // and legacy questions only retain the historical waiting-task link.
  const tasks = new Map()
  for (const t of p.tasks) if (exactId(t.id)) tasks.set(t.id, tasks.has(t.id) ? null : t)
  const questionTask = (m) => {
    if (!exactId(m.task)) return
    const t = tasks.get(m.task)
    if (!t || t.worker !== m.from || !knownNonterminalTaskStates.has(t.status)) return
    if (m.senderAttempt !== undefined) {
      if (!exactId(m.senderAttempt) || !Array.isArray(t.attempts)) return
      const matches = t.attempts.filter((attempt) => attempt?.id === m.senderAttempt)
      if (matches.length !== 1) return
      const attempt = t.attempts?.at(-1)
      if (attempt?.id !== m.senderAttempt || attempt.worker !== m.from) return
    } else if (t.status !== 'waiting') return
    return t.id
  }
  // Match the workspace's current queue head, including shared capacity
  // and delegated file ownership. Never expose the other projects.
  const usage = { waits: usageWaits(p) }
  workspaceWaits(p, usage, capacity, available)
  const shared = delegatedWaits(p, available)
  const limits = new Map(
    usage.waits.map((wait) => [wait.worker, wait.workspace ? 'workspaceCapacity' : wait.kind]),
  )
  for (const [id, w] of workers) {
    const thread = name(id)
    if (!thread || !(w.run || w.queuePaused || issues.has(id) || limits.has(id))) continue
    const r = w.run
    if (
      !add(out.threads, {
        thread,
        ...(r && { turn: turnState(r) }),
        ...(w.queuePaused && { queuePaused: true }),
        ...(issues.has(id) && { openIssue: true }),
        ...(limits.has(id) && { waitingFor: limits.get(id) }),
      })
    )
      break
  }
  for (const m of p.messages) {
    if (m.kind !== 'question' || m.dismissed || !['sent', 'received'].includes(m.state)) continue
    const from = name(m.from)
    const to = name(m.to)
    if (!from || !to || from === to) continue
    const state = confirmedStage(m)
    const task = questionTask(m)
    if (
      !add(out.questions, {
        from,
        to,
        state,
        ...(task && m.createdByUser !== true && { task }),
        ...(m.createdByUser === true && { createdByUser: true }),
        ...(escalations?.has(m.id) && awaitingUser(p, m, task) && { awaitingUser: true }),
        ...(heldByPeerGuard(p, m) && { onHold: true }),
        ...(m.failed ? { failed: true } : state !== m.state ? { retryPending: true } : {}),
      })
    )
      break
  }
  // A gate names exact task IDs. A long or repeated display name
  // must not hide a dependency visible on the active roster.
  for (const t of p.tasks) {
    const overlap = shared.get(t)
    if ((!overlap && t.status !== 'waiting') || tasks.get(t.id) !== t || !workers.get(t.worker)) continue
    const pending = (t.deps ?? []).filter((id) => {
      const dep = tasks.get(id)
      return dep && !['completed', 'cancelled'].includes(dep.status) && workers.get(dep.worker)
    })
    const gates = {
      ...(overlap &&
        tasks.get(overlap.task) &&
        workers.get(overlap.worker) && { sharedFilesWithTask: overlap.task }),
      ...(pending.length && { pendingResults: pending.slice(0, 8) }),
      ...(pending.length > 8 && { moreResults: pending.length - 8 }),
      ...(cancelledPrerequisite(t, (id) => tasks.get(id)) && { cancelledPrerequisite: true }),
      ...(t.waitReason && { checkout: true }),
      ...(t.requireCheck && !passingCheck(p, t) && { check: true }),
      ...(t.decisionRefs?.length && decisionBlocks(p, t).length && { decisionReview: true }),
    }
    if (!Object.keys(gates).length) continue
    if (!add(out.gates, { task: t.id, ...gates })) break
  }
  return out
}
