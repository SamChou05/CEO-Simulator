import { randomUUID } from 'node:crypto'

const validStream = (s) =>
  Number.isSafeInteger(s?.bytes) &&
  s.bytes >= 0 &&
  typeof s.digest === 'string' &&
  /^[a-f0-9]{64}$/.test(s.digest)
export const latestCheck = (t) => (Array.isArray(t?.checkRuns) ? t.checkRuns.at(-1) : undefined)

export function checkPending(t) {
  return latestCheck(t)?.status === 'running'
}

export function setCheckRequirement(p, t, enabled) {
  if (typeof enabled !== 'boolean' || (enabled && p.demo))
    throw new Error('A project check requires a local repository.')
  if (!enabled && !t.requireCheck) return
  if (checkPending(t)) throw new Error('Stop the active check before editing this task.')
  t.requireCheck = enabled
  t.checkGeneration = randomUUID()
  if (enabled) t.checkReason = 'Review and run a check in the assigned checkout.'
  else delete t.checkReason
}

// Only the last check can supply evidence. A newer failure, permission
// change or reassignment cannot fall back to an older successful run.
export function passingCheck(p, t) {
  if (!t?.requireCheck || t.checkReason) return
  return passingRun(p, t, t.checkGeneration)
}

// Starting checks belong to a task. Final checks belong to a single review.
// Never search the other history for a successful command.
export function passingRun(p, t, generation, codeCheckout) {
  const last = latestCheck(t)
  const worker = p.workers.find((w) => w.id === t.worker)
  if (
    !worker ||
    worker.archived ||
    typeof last?.id !== 'string' ||
    !last.id.trim() ||
    t.checkRuns.findIndex((row) => row?.id === last.id) !== t.checkRuns.length - 1 ||
    last.reason !== undefined ||
    last.status !== 'passed' ||
    last.code !== 0 ||
    last.signal ||
    !last.identity ||
    !Number.isSafeInteger(last.startedAt) ||
    last.startedAt < 1 ||
    !Number.isSafeInteger(last.endedAt) ||
    last.endedAt < last.startedAt ||
    !Number.isFinite(new Date(last.endedAt).getTime()) ||
    !last.source ||
    !last.name ||
    !validStream(last.stdout) ||
    !validStream(last.stderr) ||
    !last.branch ||
    !last.revision ||
    !last.fingerprint ||
    last.worker !== t.worker ||
    last.cwd !== (codeCheckout || worker.cwd || p.cwd) ||
    !generation ||
    last.generation !== generation
  )
    return
  return last
}

// A lead can be waiting on work in another checkout. A clean local
// revision alone cannot prove those reports were ready when a check ran.
export function pendingReportChecks(p) {
  const pending = new Set()
  const parents = new Map()
  for (const t of p.tasks)
    if (t.checkAfterDelegation && t.requireCheck && t.status === 'waiting' && t.deps.length)
      parents.set(t.id, new Set(t.deps))
  if (parents.size) {
    for (const child of p.tasks)
      if (
        child.status !== 'completed' &&
        child.status !== 'cancelled' &&
        parents.get(child.parent)?.has(child.id)
      )
        pending.add(child.parent)
  }
  return pending
}

export function checkAlerts(p, pending = pendingReportChecks(p)) {
  const items = []
  for (const t of p.tasks) {
    if (
      !t.requireCheck ||
      t.status !== 'waiting' ||
      pending.has(t.id) ||
      checkPending(t) ||
      passingCheck(p, t)
    )
      continue
    const last = latestCheck(t)
    items.push({
      kind: 'check',
      id: 'task-check:' + t.id,
      task: t.id,
      worker: t.worker,
      title: 'Check required for “' + t.title.slice(0, 100) + '”',
      reason:
        t.checkReason || last?.reason || 'Review and run an approved check before this assignment starts.',
      at: last?.endedAt || t.at,
    })
  }
  return items
}

export function recoverChecks(p) {
  let changed = false
  for (const task of [...p.tasks, ...(p.issues ?? []).filter((i) => i.kind === 'review')]) {
    if (!checkPending(task)) continue
    const reason = 'Relay restarted during the check. Inspect the checkout before trying again.'
    Object.assign(task.checkRuns.at(-1), { status: 'interrupted', reason, endedAt: Date.now() })
    if (task.kind !== 'review') task.checkReason = reason
    changed = true
  }
  return changed
}
