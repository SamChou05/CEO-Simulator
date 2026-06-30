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
export const workerKey = (w) => 'worker:' + w.id
export const limitsOf = (p) => p.usage?.limits ?? { concurrent: 0, turns: 0, peer: 0 }

// A binding thread occupies a slot immediately, but a failed bind has not
// initiated a turn. Reserve its share of the root allowance until turn/start.
function blocked(p, { root, peer }, dispatching = false) {
  const limits = limitsOf(p)
  const used = p.usage?.roots[root]
  const turns = used?.turns ?? 0
  const peers = used?.peer ?? 0
  if (limits.turns && turns >= limits.turns)
    return { kind: 'turns', reason: 'Turn budget reached for this task or message and its delegated work.' }
  if (peer && limits.peer && peers >= limits.peer)
    return { kind: 'peer', reason: 'Automatic peer turns reached their limit for this budget.' }

  let active = 0,
    pending = 0,
    peerPending = 0
  for (const other of p.workers) {
    const run = other.run
    const pendingStart = run && p.usage?.workers[workerKey(other)]?.key !== run.key
    if (dispatching && pendingStart) continue
    if (activeWorker(p, other)) active++
    if (!pendingStart) continue
    const reservation = runCharge(p, run)
    if (reservation.root !== root) continue
    pending++
    if (reservation.peer) peerPending++
  }
  if (limits.concurrent && active >= limits.concurrent)
    return { kind: 'capacity', reason: 'Waiting for a project turn slot to open.' }
  if (
    (limits.turns && turns + pending >= limits.turns) ||
    (peer && limits.peer && peers + peerPending >= limits.peer)
  )
    return { kind: 'capacity', reason: 'Waiting for a turn to finish connecting.' }
}

// Limits can change during binding or checkout inspection. At the final
// dispatch boundary count only turns that actually started, so two pending
// reservations cannot block each other after the limit is lowered. This
// check and usageStarted must run synchronously together.
export function canStartTurn(p, w) {
  return !p.usage?.limits || !blocked(p, runCharge(p, w.run), true)
}

// Remember only the scheduler's actual head candidate. No speculative holds on
// dependencies, paused queues, conflicts or turns that are merely being steered.
export function usageGate(p, w, t, m) {
  if (!p.usage?.limits) return
  const { waits } = p.usage
  const key = workerKey(w)
  const candidate = charge(p, t, m)
  const denial = blocked(p, candidate)
  if (!denial) {
    delete waits[key]
    return
  }

  const { root } = candidate
  const previous = waits[key]
  const wait = { worker: w.id, root, ...denial }
  if (t?.id) wait.task = t.id
  if (m?.id) wait.message = m.id
  const changed =
    !previous ||
    previous.task !== wait.task ||
    previous.message !== wait.message ||
    previous.root !== root ||
    previous.kind !== wait.kind ||
    previous.reason !== wait.reason
  const escalate =
    changed &&
    wait.kind !== 'capacity' &&
    !Object.values(waits).some((x) => x.root === root && x.kind !== 'capacity')
  if (changed) waits[key] = wait
  return { ...wait, changed, escalate }
}

// A task can be cancelled, reassigned or reprioritized while a project is
// paused. Never offer a renewal based on an obsolete denial.
export function usageWaits(p) {
  const waits = []
  for (const saved of Object.values(p.usage?.waits ?? {})) {
    const w = p.workers.find((x) => x.id === saved.worker)
    if (!w || w.archived || activeWorker(p, w) || p.issues.some((i) => i.worker === w.id && !i.closed))
      continue
    const m =
      !p.demo &&
      p.messages.findLast(
        (x) =>
          x.to === w.id &&
          x.state === 'sent' &&
          !x.attempt &&
          !x.failed &&
          !x.dismissed &&
          !(x.resume && p.tasks.find((task) => task.id === x.resume)?.waitReason),
      )
    if (m?.id !== saved.message) continue
    const t = saved.task && p.tasks.find((x) => x.id === saved.task)
    if (saved.task && (t?.worker !== w.id || t.status !== 'queued')) continue
    if (!m && p.tasks.find((x) => x.worker === w.id && x.status === 'queued') !== t) continue
    const candidate = charge(p, t, m)
    const denial = blocked(p, candidate)
    if (denial && candidate.root === saved.root) waits.push({ ...saved, ...denial })
  }
  return waits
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
  if (a.type !== 'usageRenew') throw new Error('Unknown usage action')
  const held = usageWaits(p).some((x) => x.kind !== 'capacity' && x.root === a.root)
  const used = held && p.usage.roots[a.root]
  if (!used || used.total !== a.total)
    throw new Error('This budget has changed. Review the latest usage before renewing.')
  used.turns = 0
  used.peer = 0
  for (const [key, wait] of Object.entries(p.usage.waits)) {
    if (wait.root === a.root) delete p.usage.waits[key]
  }
  return (
    'Renewed the turn budget for ' +
    (a.root.startsWith('task:') ? 'one task and its team' : 'one message chain')
  )
}
