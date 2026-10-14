import { loginChange } from '../work/loginChange.mjs'
import { reservationCheckout } from '../../server/worker-location.mjs'
import { after } from '../../server/usage/rotation.mjs'
import { missionRestriction, queueBlockers } from './capacityPreview.mjs'
import { scopePreview } from './scopePreview.mjs'

/** @typedef {import('./plan').Step} Step */
/** @typedef {import('./plan').MissionProject & { usage?: import('../usage/Usage').UsageSnapshot }} Project */
/** @typedef {ReturnType<typeof import('./capacityPreview.mjs').capacityPreview>} Capacity */
/** @typedef {ReturnType<typeof import('./scopePreview.mjs').scopePreview>} Scopes */
/** @typedef {{stage: number, state: 'possible' | 'wait' | 'unknown', reason: string}} Row */

const queuePause = 'Agent queue paused'

// Match runCharge's ancestry for a delegated task, resumed reply or
// delivery. Current messages carry their root; an older chain may not.
function bindingRoot(run, parents, messages) {
  const seen = new Set()
  let task = run.task
  let m = messages.get(run.delivery)
  while (!task && m) {
    if (m.usageRoot) return m.usageRoot
    if (m.resume) {
      task = m.resume
      break
    }
    const source = m.replyTo && messages.get(m.replyTo)
    if (!source || seen.has(source.id)) {
      if (!m.task) return 'message:' + m.id
      task = m.task
      break
    }
    seen.add(m.id)
    m = source
  }
  seen.clear()
  while (parents.has(task)) {
    if (seen.has(task)) return 'task:' + [...seen].sort()[0]
    seen.add(task)
    task = parents.get(task)
  }
  if (task) return 'task:' + task
}

// A full project can hide another limit. When a trial opens slots, older
// candidates still share the remaining mission, root and peer allowances.
function queueBudgets(p, capacity, displaced) {
  const result = new Map()
  const usage = p.usage
  const { turns, peer } = usage?.limits || {}
  if (
    (!capacity.size && !displaced.size) ||
    !(turns || peer || usage?.ceilings || usage?.missions?.length) ||
    !Array.isArray(usage?.workers)
  )
    return result
  const waits = [...capacity.values()]
  const needed = new Set(waits.map((w) => w.root))
  const missions = new Map((usage.missions || []).map((m) => [m.id, m.turnLimit - m.total]))
  const missionByRoot = new Map()
  for (const m of p.missions || []) {
    if (!missions.has(m.id)) continue
    for (const step of m.steps) missionByRoot.set('task:' + step.task, m.id)
  }
  const messages = new Map()
  if (waits.some((w) => w.message) || p.workers.some((w) => w.run?.delivery)) {
    for (const m of p.messages) messages.set(m.id, m)
  }
  // A live turn already counted by the ledger must never be reserved again.
  const reservations = new Map()
  const pending = new Set(
    usage.workers
      .filter((w) => w && (w.active || displaced.has(w.worker)) && w.startedAt == null)
      .map((w) => w.worker),
  )
  if (!p.demo && pending.size) {
    const parents = new Map(p.tasks.filter((t) => t.parent).map((t) => [t.id, t.parent]))
    for (const { id, run } of p.workers) {
      if (!run || run.turn || !pending.has(id)) continue
      const root = bindingRoot(run, parents, messages)
      if (!root) continue
      needed.add(root)
      reservations.set(id, { root, message: messages.get(run.delivery) })
    }
  }
  const roots = new Map()
  for (const row of usage.roots || []) if (needed.has(row.root)) roots.set(row.root, row)
  const pools = new Map()
  function limits(root, message) {
    const allowances = []
    function share(key, left) {
      if (!pools.has(key)) pools.set(key, { left })
      allowances.push(pools.get(key))
    }
    const used = roots.get(root)
    const m = missionByRoot.get(root)
    if (m) share('mission:' + m, missions.get(m))
    const ceiling = usage.ceilings?.[root]
    if (ceiling) share('ceiling:' + root, ceiling - (used?.total || 0))
    if (turns) share(root, turns - (used?.turns || 0))
    if (peer && message?.from && !message.createdByUser) share('peer:' + root, peer - (used?.peer || 0))
    return allowances
  }
  for (const [worker, wait] of capacity) {
    if (wait.root) result.set(worker, limits(wait.root, messages.get(wait.message)))
  }
  for (const [id, { root, message }] of reservations) {
    const allowances = limits(root, message)
    if (displaced.has(id)) result.set(id, allowances)
    else for (const pool of allowances) pool.left--
  }
  return result
}

/** @param {Project} p
 * @param {Project[]} projects */
export function launchQueue(p, projects = []) {
  const busy = new Set()
  const holds = new Map()
  const capacity = new Map()
  for (const row of Array.isArray(p.usage?.workers) ? p.usage.workers : [])
    if (row?.active) busy.add(row.worker)
  const cap = p.usage?.limits?.concurrent
  for (const wait of Array.isArray(p.usage?.waits) ? p.usage.waits : []) {
    if (!wait || (p.demo && wait.workspace)) continue
    if (wait.kind !== 'capacity') holds.set(wait.worker, 'Earlier work needs a budget decision')
    else if (wait.workspace) capacity.set(wait.worker, wait)
    // With project capacity left, a local capacity denial represents a pending
    // reservation against a root, peer or mission limit.
    else if ((wait.task || wait.message) && (cap === 0 || busy.size < cap))
      holds.set(wait.worker, 'Earlier work awaits a connecting turn')
    else capacity.set(wait.worker, wait)
  }
  // When the project is full, a higher trial cap can make another
  // in-flight bind eligible. Paused or policy-held queues cannot reclaim a slot.
  const displaced = new Set()
  if (!p.demo && cap && busy.size >= cap) {
    for (const w of p.workers)
      if (w.run && !w.queuePaused && !w.effortHold && !busy.has(w.id)) displaced.add(w.id)
  }
  const budgets = queueBudgets(p, capacity, displaced)
  const queued = new Map()
  const { issues, held } = queueBlockers(p.issues)
  const incoming = new Map()
  const questions = new Set()
  const checking = new Set()
  const resumable = new Map()
  const workers = new Map(p.workers.map((w) => [w.id, w]))
  for (const t of p.tasks) {
    if (t.status === 'working' || t.status === 'blocked') busy.add(t.worker)
    if (t.status === 'queued') {
      if (t.delegatedWait) holds.set(t.worker, 'Earlier work awaits checkout')
      if (!queued.has(t.worker)) queued.set(t.worker, t)
      if (!t.waitReason) resumable.set(t.id, t)
    }
    const run = t.checkRuns?.at(-1)
    if (run?.status === 'running') checking.add(run.cwd || workers.get(t.worker)?.cwd || p.cwd)
  }
  // Local checks lock a checkout across projects. File ownership is project-local.
  for (const project of projects) {
    if (project.id === p.id) continue
    for (const t of project.tasks) {
      const run = t.checkRuns?.at(-1)
      if (run?.status === 'running' && run.cwd) checking.add(run.cwd)
    }
  }
  for (const m of p.messages) {
    if (m.dismissed || held.has(m.id)) continue
    if (m.kind === 'question' && m.state !== 'acted') questions.add(m.from)
    if (m.resume && resumable.get(m.resume)?.worker !== m.to) continue
    // Newest first. Keep the oldest eligible delivery, as nextDelivery does.
    if (!p.demo && m.state === 'sent' && !m.attempt && !m.failed && !m.defer) incoming.set(m.to, m)
  }
  // Keep the potentially long assignment and message scans out of keystrokes.
  return after(p.workers, p.dispatchAfter)
    .filter((w) => !w.archived)
    .map((w) => {
      const issue = issues.get(w.id)?.kind
      const mail = incoming.get(w.id)
      // Keep a running turn in the slot count and checkout conflicts. Only
      // new assignments and deliveries are held by a pause or effort policy.
      const wait =
        (w.queuePaused ? queuePause : '') ||
        (!p.demo && !p.activityStale && !p.storageHold && w.effortHold) ||
        (issue === 'review' ? 'Review pending' : issue ? 'Inbox decision pending' : '') ||
        (busy.has(w.id) || w.run ? 'Owner busy' : '') ||
        (checking.has(reservationCheckout(p, w)) ? 'Checkout check running' : '') ||
        (!mail && questions.has(w.id) ? 'Awaiting a reply' : '')
      const ahead = mail ? 'Message ahead' : queued.has(w.id) ? 'Queued work ahead' : ''
      const task = mail ? resumable.get(mail.resume) : queued.get(w.id)
      return {
        id: w.id,
        wait,
        ahead,
        hold: holds.get(w.id),
        capacity: capacity.has(w.id),
        workspaceWait: !!capacity.get(w.id)?.workspace,
        displaced: displaced.has(w.id),
        budgets: budgets.get(w.id) || [],
        task,
        stage: 0,
      }
    })
}

// Launch consumes this specific proposal review in the same transaction.
/** @param {Project} p
 * @param {import('../types').Panel['proposal']} [proposal] */
export function launchProject(p, proposal) {
  const release =
    proposal &&
    p.tasks.find(
      (t) => t.id === proposal.task && t.planOnly && t.status === 'blocked' && t.proposal?.id === proposal.id,
    )
  if (release)
    p = {
      ...p,
      tasks: p.tasks.filter((t) => t !== release),
      issues: p.issues.filter(
        (i) => i.kind !== 'review' || i.task !== release.id || i.proposalId !== proposal.id,
      ),
    }
  return p
}

/**
 * Keep tentative queue ownership out of current overlap warnings. Only
 * the forecast uses the temporary stage numbers for existing assignments.
 * @param {Project} project
 * @param {Step[]} steps
 * @param {Scopes} scope
 * @param {Project[]} [projects]
 * @param {import('../types').Panel['proposal']} [proposal]
 */
export function forecastInputs(project, steps, scope, projects, proposal) {
  const p = launchProject(project, proposal)
  const queue = launchQueue(p, projects)
  const candidates = []
  for (const owner of queue) {
    if (owner.wait || owner.hold || !owner.task?.files) continue
    owner.stage = steps.length + candidates.length + 1
    candidates.push({ id: 'queue:' + owner.stage, worker: owner.id, files: owner.task.files, deps: [] })
  }
  const projected = candidates.length || p !== project ? scopePreview(p, [...steps, ...candidates]) : scope
  return { queue, scope: { ...projected, index: indexConflicts(projected) } }
}

// Reuse conflict lookups as the trial cap changes.
function indexConflicts(scope) {
  const current = new Map()
  const pairs = new Map()
  for (const { stage, task, checking, otherStage } of scope.conflicts) {
    if (task && !current.has(stage)) current.set(stage, { checking })
    if (otherStage) {
      for (const [a, b] of [
        [stage, otherStage],
        [otherStage, stage],
      ]) {
        if (!pairs.has(a)) pairs.set(a, [])
        pairs.get(a).push(b)
      }
    }
  }

  return { current, pairs }
}

/**
 * One possible first scheduler pass, in current dispatch order. Stage numbers
 * always match the editor. Never simulate durations, retries or later rounds.
 * @param {ReturnType<typeof launchQueue>} queue
 * @param {Step[]} steps
 * @param {Capacity} info
 * @param {Scopes & {index?: ReturnType<typeof indexConflicts>}} scope
 * @param {number | undefined} [limit]
 * @param {number | string | undefined} [turnLimit]
 */
export function firstTurns(queue, steps, info, scope, limit = info.limit, turnLimit = 0) {
  const owners = new Map(info.owners.map(({ worker }) => [worker.id, worker]))
  const numbers = new Map(steps.map((step, i) => [step.id, i + 1]))
  const { current, pairs } = scope.index ?? indexConflicts(scope)
  const stopped = info.paused
    ? 'Needs project resume'
    : info.connection === 'changed'
      ? loginChange.label
      : info.connection === 'offline'
        ? 'Offline'
        : info.connection === 'signed-out'
          ? 'Signed out'
          : ''
  const unknown =
    info.connection === 'unknown' ||
    info.workspace === null ||
    info.active === undefined ||
    limit === undefined ||
    !Number.isSafeInteger(limit) ||
    limit < 0 ||
    typeof turnLimit !== 'number' ||
    !Number.isSafeInteger(turnLimit) ||
    turnLimit < 0 ||
    turnLimit > 1_000_000
  // Project the same worker-order reservations as the scheduler before
  // giving any spare slots to the older queue or the new mission.
  const spent = new Map()
  const exhausted = (owner) => owner.budgets.some((pool) => (spent.get(pool) || 0) >= pool.left)
  function reserve(owner) {
    for (const pool of owner.budgets) spent.set(pool, (spent.get(pool) || 0) + 1)
  }
  let active = info.active
  if (active !== undefined && limit !== info.limit) {
    for (const owner of queue) {
      if (limit && active >= limit) break
      if (!owner.displaced || info.accountHolds.has(owner.id) || exhausted(owner)) continue
      reserve(owner)
      active++
    }
  }
  const restored = active !== undefined && info.active !== undefined ? active - info.active : 0
  // Restoring an existing bind uses only a project slot. Each *new*
  // start (including an older queue) needs a slot under both limits.
  const projectSlots = limit && active !== undefined ? Math.max(0, limit - active) : Infinity
  const workspaceSlots = info.workspace?.free ?? Infinity
  const workspaceLimited = workspaceSlots <= projectSlots
  const available = Math.min(projectSlots, workspaceSlots)
  const free =
    info.workspace === null || limit === undefined || active === undefined || !Number.isFinite(available)
      ? undefined
      : available
  let slots = available
  let possible = 0,
    ahead = 0
  const first = new Map()
  /** @type {Row[]} */
  const rows = steps.map((step, index) => {
    const stage = index + 1
    let reason = ''
    const owner = owners.get(step.worker)
    const restriction = owner && missionRestriction(owner)
    if (!owner) reason = 'Choose an owner'
    else if (!step.title.trim()) reason = 'Add a stage title'
    else if (restriction) reason = info.accountHolds.get(owner.id) || restriction
    else if (step.deps.length) {
      const deps = step.deps.map((id) => numbers.get(id))
      const reviews = deps.filter((n) => n && steps[n - 1].review)
      reason = (deps.length === 1 ? 'After stage ' : 'After stages ') + deps.map((n) => n || '?').join(', ')
      if (reviews.length) reason += ' · review ' + reviews.join(', ')
      if (step.codeDeps.length) reason += ' · verify commit'
    } else if (first.has(step.worker)) reason = 'Owner shared with stage ' + first.get(step.worker).stage
    /** @type {Row} */
    const row = { stage, state: 'wait', reason }
    if (!reason) first.set(step.worker, row)
    // Keep dependency and shared-owner explanations alongside a pause.
    if (owner?.queuePaused) row.reason = [reason || stopped, queuePause].filter(Boolean).join(' · ')
    return row
  })

  // The coordinator appends these assignments behind current work and
  // dispatches at most one turn per idle owner. A queued task may itself
  // be held, so the number of earlier starts is an assumption.
  const reserved = new Set()
  // Applying an increased cap pumps the queues before launchMission can
  // append new stages, including for owners late in the project roster.
  const order =
    limit === info.limit ? queue : [...queue.filter((o) => o.capacity), ...queue.filter((o) => !o.capacity)]
  for (const owner of order) {
    const row = first.get(owner.id)
    const reason = stopped || info.accountHolds.get(owner.id) || owner.wait
    if (reason) {
      if (row && !row.reason) row.reason = reason
      continue
    }
    const stage = owner.ahead ? owner.stage : row?.stage
    const other = pairs.get(stage)?.find((n) => reserved.has(n))
    const conflict = current.has(stage) || other
    if (owner.ahead) {
      if (row) row.reason = owner.hold || owner.ahead
      if (unknown || owner.hold) continue
      if (conflict && !owner.task?.allowOverlap) {
        if (!current.get(stage)?.checking) reserved.add(stage)
      } else if (exhausted(owner)) {
        if (row) row.reason = 'Earlier work awaits a turn allowance'
      } else if (row && owner.workspaceWait && !slots && workspaceLimited) {
        row.reason = 'Earlier work needs a workspace slot'
      } else if (slots > 0) {
        if (stage) reserved.add(stage)
        reserve(owner)
        ahead++
        slots--
      }
      continue
    }
    if (!row) continue
    if (current.get(stage)?.checking) row.reason = 'Checkout check in progress'
    else if (conflict) {
      row.reason = current.has(stage)
        ? 'Files in use · overlap review'
        : other > steps.length
          ? 'Overlaps earlier queued work'
          : 'Overlaps stage ' + other
      // A conflict awaiting review also holds its declared scope.
      reserved.add(row.stage)
    } else if (unknown) {
      row.state = 'unknown'
      row.reason = 'Availability unknown'
    } else if (turnLimit && possible >= turnLimit) row.reason = 'Mission turn limit'
    else if (!slots) row.reason = workspaceLimited ? 'Needs a workspace slot' : 'Needs a free slot'
    else {
      row.state = 'possible'
      row.reason = 'Could start'
      reserved.add(row.stage)
      possible++
      slots--
    }
  }
  return { rows, free, ahead, restored, possible: unknown && !stopped ? undefined : possible }
}
