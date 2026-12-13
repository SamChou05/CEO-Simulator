import { loginChange } from '../work/loginChange.mjs'
import { profileConflict } from '../../server/accounts/routing.mjs'

/** @typedef {import('../types').Project & { usage?: import('../usage/Usage').UsageSnapshot }} Project */
/** @typedef {Pick<import('../types').Snapshot, 'online' | 'signedIn' | 'accountChanged' | 'accounts' | 'workspaceCapacity'>} Snapshot */
/** @typedef {{ worker: import('../types').Worker, stages: number[], busy: boolean, slot?: boolean, queued: number, issue?: import('../types').Issue, question?: import('../types').Message }} Owner */

// Projected alerts hold a task or delivery, not the whole worker. A
// parked exchange also lets its sender take unrelated assignments.
/** @param {Project['issues']} list */
export function queueBlockers(list) {
  /** @type {Map<string, import('../types').Issue>} */
  const issues = new Map()
  /** @type {Set<string>} */
  const held = new Set()
  for (const issue of list) {
    if (issue.closed) continue
    if (issue.kind === 'exchange') {
      if (issue.message) held.add(issue.message)
      for (const id of issue.deliveries || []) held.add(id)
    } else if (!['budget', 'check', 'decision change'].includes(issue.kind) && !issues.has(issue.worker)) {
      issues.set(issue.worker, issue)
    }
  }
  return { issues, held }
}

/** @param {number | undefined} value */
const validLimit = (value) =>
  value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined

/** @returns {'demo' | 'changed' | 'offline' | 'signed-out' | 'online' | 'unknown'} */
function connection(demo, snapshot) {
  if (demo) return 'demo'
  if (
    Array.isArray(snapshot?.accounts) && snapshot.accounts.length
      ? snapshot.accounts.every((a) => a?.accountChanged === true)
      : snapshot?.accountChanged === true
  )
    return 'changed'
  if (snapshot?.online === false) return 'offline'
  if (snapshot?.online !== true) return 'unknown'
  if (snapshot.signedIn === false) return 'signed-out'
  return snapshot.signedIn === true ? 'online' : 'unknown'
}

export function accountMismatch(worker, account) {
  if (worker.threadAccountMismatch || profileConflict(worker, account))
    return 'Thread and account do not match'
}

// This restriction applies to new mission stages only. A direct text
// assignment already in the queue may still consume a slot.
export function missionRestriction(owner) {
  if (owner.provider === 'claude') return 'Claude supports independent text assignments only'
}

// Aggregate connectivity means at least one account can dispatch. Check
// the whole roster here because older queues also compete for free slots.
/**
 * @param {Project} p
 * @param {Snapshot | undefined} snapshot
 * @param {Set<string>} queued
 */
function accountHolds(p, snapshot, queued) {
  /** @type {Map<string, string>} */
  const holds = new Map()
  if (p.demo || !snapshot || p.activityStale || p.storageHold) return holds
  const accounts = Array.isArray(snapshot.accounts) ? snapshot.accounts : []
  /** @type {Map<string, import('../types').Account | undefined>} */
  const byId = new Map()
  for (const account of accounts) {
    if (account?.id) byId.set(account.id, byId.has(account.id) ? undefined : account)
  }
  for (const worker of p.workers) {
    const { id, accountId = 'default', archived } = worker
    if (archived) continue
    const account = byId.get(accountId)
    const mismatch = accountMismatch(worker, account)
    if (mismatch) {
      holds.set(id, mismatch)
      continue
    }
    // Without the pool the host reports only the default connection.
    // An agent bound to a removed account must never inherit that status.
    if (accountId === 'default' && !accounts.length) {
      if (snapshot.accountChanged === true) holds.set(id, loginChange.label)
      continue
    }
    if (!account) {
      holds.set(id, 'Account unavailable')
      continue
    }
    const status = connection(false, account)
    if (status !== 'online') {
      const reason =
        status === 'changed'
          ? loginChange.label
          : status === 'offline'
            ? 'Offline'
            : status === 'signed-out'
              ? 'Signed out'
              : 'Connection unknown'
      holds.set(id, (account.name || accountId) + ' · ' + reason)
    } else if (worker.provider === 'claude' && worker.textAssignmentHold && !worker.run && queued.has(id)) {
      // Cancelling a turn can retire its conversation while a second task
      // still waits for capacity. That task cannot start on this session.
      holds.set(id, worker.textAssignmentHold === 'new-worker' ? 'New agent required' : 'Session unverified')
    }
  }
  return holds
}

// Relay includes a usage row for every worker, including archived agents.
// A partial or mismatched roster cannot tell us how many slots remain.
function activeWorkers(workers, rows) {
  if (!Array.isArray(rows) || rows.length !== workers.size) return
  const seen = new Set()
  const active = new Set()
  for (const row of rows) {
    const owner = workers.get(row?.worker)
    if (!owner || seen.has(owner.id) || typeof row.active !== 'boolean') return
    // A paused or competing bind can reserve its owner without holding
    // a slot. A submitted start has a ledger timestamp even before the RPC
    // returns a turn ID. Conflicting or partial snapshots stay unknown.
    if (!row.active) {
      const run = owner.run
      if (
        row.startedAt != null ||
        (run && (!run.key || run.turn || run.settings || !(run.task || run.delivery)))
      )
        return
    }
    seen.add(owner.id)
    if (row.active) active.add(owner.id)
  }
  return active
}

// A run occupies a workspace slot even when its connecting agent has
// released a project slot. The host already includes connecting in occupied.
// Older hosts omit this snapshot. A partial report is unknown, not unlimited.
/**
 * @param {Project} p
 * @param {import('../types').Snapshot['workspaceCapacity']} value
 * @param {number | undefined} active
 */
function workspaceSlots(p, value, active) {
  if (p.demo) return
  if (value === undefined) {
    if (Array.isArray(p.usage?.waits) && p.usage.waits.some((w) => w?.workspace)) return null
    return
  }
  if (!value) return null
  const { limit, occupied, connecting, revision } = value
  if (
    [limit, occupied, connecting, revision].some((n) => validLimit(n) === undefined) ||
    connecting > occupied ||
    occupied < (active ?? 0) ||
    occupied < p.workers.filter((w) => w.run).length
  )
    return null
  return { limit, occupied, connecting, free: limit ? Math.max(0, limit - occupied) : undefined }
}

/**
 * Project facts at the last snapshot. Roots describe the graph only.
 * @param {Project} p
 * @param {ReadonlyArray<Pick<import('./plan').Step, 'worker' | 'deps'>>} steps
 * @param {Snapshot} [snapshot]
 */
export function capacityPreview(p, steps, snapshot) {
  const workers = new Map(p.workers.map((w) => [w.id, w]))
  // A disconnected tab retains its last signed-in snapshot. A storage
  // hold also prevents new dispatch even when that snapshot has free slots.
  const unavailable = !p.demo && (p.activityStale || p.storageHold)
  const occupied = unavailable ? undefined : activeWorkers(workers, p.usage?.workers)
  const active = occupied?.size
  const limits = p.usage?.limits
  const limit = validLimit(limits?.concurrent)
  const free = limit && active !== undefined ? Math.max(0, limit - active) : undefined
  /** @type {Map<string, Owner>} */
  const owners = new Map()
  /** @type {number[]} */
  const roots = []
  /** @type {number[]} */
  const unassigned = []
  steps.forEach((step, index) => {
    const number = index + 1
    if (!step.deps.length) roots.push(number)
    const worker = workers.get(step.worker)
    if (!worker || worker.archived) {
      unassigned.push(number)
      return
    }
    const owner = owners.get(worker.id)
    if (owner) owner.stages.push(number)
    else {
      const slot = occupied?.has(worker.id)
      const busy = !!worker.run || !!slot
      owners.set(worker.id, { worker, stages: [number], busy, slot, queued: 0 })
    }
  })

  // Reviews can tie up an owner without consuming a turn slot.
  const queued = new Set()
  for (const task of p.tasks) {
    if (task.status === 'queued') queued.add(task.worker)
    const owner = owners.get(task.worker)
    if (!owner) continue
    if (task.status === 'working' || task.status === 'blocked') owner.busy = true
    if (task.status === 'queued') owner.queued++
  }
  const { issues, held } = queueBlockers(p.issues)
  for (const owner of owners.values()) owner.issue = issues.get(owner.worker.id)
  for (const message of p.messages) {
    if (held.has(message.id)) continue
    const owner = message.from && owners.get(message.from)
    if (owner && message.kind === 'question' && message.state !== 'acted' && !message.dismissed)
      owner.question ??= message
  }
  return {
    roots,
    owners: [...owners.values()],
    unassigned,
    paused: !!p.paused,
    connection: connection(p.demo, snapshot),
    accountHolds: accountHolds(p, snapshot, queued),
    active,
    limit,
    free,
    workspace: unavailable ? null : workspaceSlots(p, snapshot?.workspaceCapacity, active),
    turns: validLimit(limits?.turns),
    peer: validLimit(limits?.peer),
  }
}
