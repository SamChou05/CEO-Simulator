import { nextDelivery } from '../delivery.mjs'
import { queueHead } from '../queue-head.mjs'
import { hasUsageLimits, increaseMission, missionForRoot } from './missions.mjs'

// Prefix keys because task and message IDs are user-supplied and may coincide.
function taskRoot(p, id) {
  const seen = new Set()
  while (id) {
    if (seen.has(id)) return 'task:' + [...seen].sort()[0]
    seen.add(id)
    const parent = p.tasks.find((t) => t.id === id)?.parent
    if (!parent) return 'task:' + id
    id = parent
  }
}

function messageRoot(p, m) {
  const seen = new Set()
  while (m) {
    if (m.usageRoot) return m.usageRoot
    if (m.resume) return taskRoot(p, m.resume)
    const source = m.replyTo && p.messages.find((other) => other.id === m.replyTo)
    if (!source || seen.has(source.id)) return m.task ? taskRoot(p, m.task) : 'message:' + m.id
    seen.add(m.id)
    m = source
  }
}

// Capture lineage before the sender goes idle. In a dedicated delivery turn
// there is no active task, and an ordinary follow-up need not have replyTo.
export function tagUsageMessage(p, m) {
  if (m.usageRoot) return
  const run = !m.createdByUser && m.from && p.workers.find((w) => w.id === m.from)?.run
  const delivery = run?.delivery && p.messages.find((x) => x.id === run.delivery)
  m.usageRoot =
    m.replyTo || m.resume || m.task
      ? messageRoot(p, m)
      : taskRoot(p, run?.task) || messageRoot(p, delivery) || 'message:' + m.id
}

export const charge = (p, t, m) => ({
  root: taskRoot(p, t?.id) || messageRoot(p, m),
  peer: !!m?.from && !m.createdByUser,
})

export function runCharge(p, run) {
  const m = run.delivery && p.messages.find((x) => x.id === run.delivery)
  return charge(p, { id: run.task }, m)
}

export const workerKey = (w) => 'worker:' + w.id
export const pendingStart = (p, w) =>
  !!w.run?.key && !w.run.turn && p.usage?.workers[workerKey(w)]?.key !== w.run.key

export function activeWorker(p, w) {
  if (!p.demo) return !!w.run
  // An example question resumes in place when answered. It still holds a
  // simulated slot, unlike a review or an overlap check between turns.
  return p.tasks.some(
    (t) =>
      t.worker === w.id &&
      (t.status === 'working' ||
        (t.status === 'blocked' &&
          p.issues.some((i) => i.task === t.id && !i.closed && i.kind === 'question'))),
  )
}

export const ledger = (p) => (p.usage ??= { roots: {}, workers: {}, waits: {} })
export const limitsOf = (p) => p.usage?.limits ?? { concurrent: 0, turns: 0, peer: 0 }

// A paused connection can resume while a sibling is still connecting.
// Count submitted turns first, then reserve only the remaining allowances
// in queue order. This projection never grants a right to dispatch.
export function activeHelpers(p) {
  return (p.tasks ?? []).flatMap((t) => t.subagents?.filter((x) => x.status === 'running') ?? [])
}
export function turnSlots(p, includePending = true) {
  const active = new Set(activeHelpers(p))
  const pending = new Map()
  const slots = { active, pending }
  for (const w of p.workers) {
    if (activeWorker(p, w) && !pendingStart(p, w)) active.add(w)
  }
  if (includePending && !p.demo) {
    const limited = hasUsageLimits(p)
    for (const w of p.workers) {
      if (w.queuePaused || !pendingStart(p, w)) continue
      if (!limited || !blocked(p, runCharge(p, w.run), slots, true)) active.add(w)
    }
  }
  return slots
}

function blocked(p, { root, peer }, { active, pending }, reserve = false) {
  const mission = missionForRoot(p, root)
  const ceiling = root?.startsWith('task:') && p.usage?.ceilings?.[root]
  if (!mission && !ceiling && !p.usage?.limits) return
  // One decision covers all stages, even when a root also needs renewal.
  // Retain the original charge key so a later increase can reveal that hold.
  if (mission && mission.total >= mission.turnLimit)
    return {
      kind: 'mission',
      root: 'mission:' + mission.id,
      mission: mission.id,
      turnLimit: mission.turnLimit,
      workRoot: root,
      reason: 'Mission turn limit reached across all stages and delegated work.',
    }
  const limits = limitsOf(p)
  const { total = 0, turns = 0, peer: peers = 0 } = p.usage?.roots[root] ?? {}
  // Renewal only clears the project counters. A lifetime hold must be
  // resolved on the assignment before a renewal can release its next turn.
  if (ceiling && total >= ceiling)
    return {
      kind: 'ceiling',
      turnLimit: ceiling,
      reason: 'Assignment lifetime turn ceiling reached, including delegated work and message turns.',
    }
  if (limits.turns && turns >= limits.turns)
    return { kind: 'turns', reason: 'Turn budget reached for this task or message and its delegated work.' }
  if (peer && limits.peer && peers >= limits.peer)
    return { kind: 'peer', reason: 'Automatic peer turns reached their limit for this budget.' }
  if (limits.concurrent && active.size >= limits.concurrent)
    return { kind: 'capacity', reason: 'Waiting for a project turn slot to open.' }

  const pools = []
  if (mission) pools.push(['mission:' + mission.id, mission.turnLimit - mission.total])
  if (ceiling) pools.push(['ceiling:' + root, ceiling - total])
  if (limits.turns) pools.push([root, limits.turns - turns])
  if (peer && limits.peer) pools.push(['peer:' + root, limits.peer - peers])
  if (pools.some(([key, left]) => (pending.get(key) ?? 0) >= left))
    return { kind: 'capacity', reason: 'Waiting for a turn to finish connecting.' }
  if (reserve) {
    for (const [key] of pools) pending.set(key, (pending.get(key) ?? 0) + 1)
  }
}

// Limits can change during binding or checkout inspection. At the final
// dispatch boundary count only turns that actually started, so two pending
// reservations cannot block each other after the limit is lowered. This
// check and usageStarted must run synchronously together.
export function canStartTurn(p, w) {
  return !hasUsageLimits(p) || !blocked(p, runCharge(p, w.run), turnSlots(p, false))
}

function currentWait(p, w, t, m, slots) {
  const candidate = charge(p, t, m)
  const denial = blocked(p, candidate, slots)
  if (!denial) return
  const wait = { worker: w.id, root: candidate.root, ...denial }
  if (t?.id) wait.task = t.id
  if (m?.id) wait.message = m.id
  return wait
}

// Remember only the scheduler's actual head candidate. No speculative holds on
// dependencies, paused queues, conflicts or turns that are merely being steered.
export function usageGate(p, w, t, m) {
  if (!hasUsageLimits(p)) return
  const { waits } = ledger(p)
  const key = workerKey(w)
  const slots = turnSlots(p)
  const wait = currentWait(p, w, t, m, slots)
  if (!wait) {
    delete waits[key]
    return
  }

  const { root } = wait
  const previous = waits[key]
  // A cancelled worker can retain an old denial. Deduplicate lifetime
  // warnings only within the same approved allowance.
  const sameBudget = (x) => x.root === root && x.turnLimit === wait.turnLimit
  const changed =
    !previous ||
    previous.task !== wait.task ||
    previous.message !== wait.message ||
    !sameBudget(previous) ||
    previous.kind !== wait.kind ||
    previous.reason !== wait.reason
  // Withdrawal or pause can leave a denial in storage after its queue
  // head disappears. Only a still-visible sibling can cover a new warning.
  const sameHold = (x) => x && x.kind !== 'capacity' && sameBudget(x)
  const escalate =
    changed &&
    wait.kind !== 'capacity' &&
    !Object.values(waits).some((x) => sameHold(x) && sameHold(liveWait(p, x, slots)))
  if (changed) waits[key] = wait
  return { ...wait, changed, escalate }
}

// A failed delivery can exhaust its own allowance. Resume queues a new
// attempt, so its previous review no longer offers Dismiss. Bind dismissal
// to that exact retry, never a first dispatch or an assignment's answer.
function retryIssue(p, m) {
  if (!m || m.failed !== false || m.replyTo || m.resume || m.actedAt) return
  if (p.messages.some((other) => other !== m && other.id === m.id)) return
  const issue = p.issues.find((i) => i.message === m.id && i.worker === m.to)
  if (
    !issue?.id ||
    issue.closed !== 'Resume' ||
    issue.task ||
    issue.deliveries ||
    !['delivery', 'failed', 'interrupted'].includes(issue.kind) ||
    p.issues.some((other) => other !== issue && other.id === issue.id)
  )
    return
  return issue.id
}

// A task can be cancelled, reassigned or reprioritized while a project is
// paused. Never offer a renewal based on an obsolete denial.
function liveWait(p, saved, slots) {
  const w = p.workers.find((x) => x.id === saved.worker)
  if (
    !w ||
    w.queuePaused ||
    w.archived ||
    activeWorker(p, w) ||
    p.issues.some((i) => i.worker === w.id && !i.closed)
  )
    return
  const m = p.demo ? undefined : nextDelivery(p, w.id)
  if (m?.id !== saved.message) return
  const head = queueHead(p, w, m)
  if (!head || head.task?.id !== saved.task) return
  const wait = currentWait(p, w, head.task, head.delivery, slots)
  if (!wait || (wait.workRoot ?? wait.root) !== (saved.workRoot ?? saved.root)) return
  const retry = wait.kind !== 'capacity' && retryIssue(p, m)
  if (retry) wait.retryIssue = retry
  return wait
}

export function usageWaits(p, slots = turnSlots(p)) {
  return Object.values(p.usage?.waits ?? {})
    .map((saved) => liveWait(p, saved, slots))
    .filter(Boolean)
}

export function usageAction(p, a) {
  if (a.type === 'usageLimits') {
    const { concurrent, turns, peer } = a
    const limits = { concurrent, turns, peer }
    if (!Object.values(limits).every((v) => Number.isSafeInteger(v) && v >= 0))
      throw new Error('Enter a nonnegative whole number for each turn limit.')
    ledger(p).limits = limits
    return 'Updated project turn limits'
  }
  if (a.type === 'usageMissionIncrease') return increaseMission(p, a, usageWaits(p))
  if (a.type !== 'usageRenew') throw new Error('Unknown usage action')
  const held = usageWaits(p).some((x) => (x.kind === 'turns' || x.kind === 'peer') && x.root === a.root)
  const used = held && p.usage.roots[a.root]
  if (!used || used.total !== a.total)
    throw new Error('This budget has changed. Review the latest usage before renewing.')
  used.turns = 0
  used.peer = 0
  for (const [key, wait] of Object.entries(p.usage.waits)) {
    if ((wait.workRoot ?? wait.root) === a.root) delete p.usage.waits[key]
  }
  return (
    'Renewed the turn budget for ' +
    (a.root.startsWith('task:') ? 'one task and its team' : 'one message chain')
  )
}
