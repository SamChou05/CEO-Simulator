/** @typedef {import('./plan').Step} Step */
/** @typedef {import('../types').Project & { usage?: import('../usage/Usage').UsageSnapshot }} Project */
/** @typedef {ReturnType<typeof import('./capacityPreview.mjs').capacityPreview>} Capacity */
/** @typedef {ReturnType<typeof import('./scopePreview.mjs').scopePreview>} Scopes */
/** @typedef {{stage: number, state: 'possible' | 'wait' | 'unknown', reason: string}} Row */

// Projected inbox alerts are not stored worker-wide stops. An exchange
// awaiting intervention parks its messages, not an unrelated assignment.
const alerts = new Set(['budget', 'exchange', 'check', 'decision change'])

/** @param {Project} p */
export function launchQueue(p) {
  const busy = new Set()
  const holds = new Map()
  for (const row of Array.isArray(p.usage?.workers) ? p.usage.workers : [])
    if (row?.active) busy.add(row.worker)
  for (const wait of Array.isArray(p.usage?.waits) ? p.usage.waits : [])
    if (wait && wait.kind !== 'capacity') holds.set(wait.worker, 'Earlier work needs a budget decision')
  const queued = new Set()
  const held = new Set()
  const incoming = new Set()
  const questions = new Set()
  const issues = new Map()
  const checking = new Set()
  const resumable = new Map()
  const workers = new Map(p.workers.map((w) => [w.id, w]))
  for (const t of p.tasks) {
    if (t.status === 'working' || t.status === 'blocked') busy.add(t.worker)
    if (t.status === 'queued') {
      if (t.delegatedWait) holds.set(t.worker, 'Earlier work awaits checkout')
      queued.add(t.worker)
      if (!t.waitReason) resumable.set(t.id, t.worker)
    }
    if (t.checkRuns?.at(-1)?.status === 'running') checking.add(workers.get(t.worker)?.cwd || p.cwd)
  }
  for (const i of p.issues) {
    if (i.closed) continue
    if (!alerts.has(i.kind)) issues.set(i.worker, i.kind)
    if (i.kind === 'exchange') {
      if (i.message) held.add(i.message)
      for (const id of i.deliveries || []) held.add(id)
    }
  }
  for (const m of p.messages) {
    if (m.dismissed || held.has(m.id)) continue
    if (m.kind === 'question' && m.state !== 'acted') questions.add(m.from)
    if (m.resume && resumable.get(m.resume) !== m.to) continue
    if (!p.demo && m.state === 'sent' && !m.attempt && !m.failed && !m.defer) incoming.add(m.to)
  }
  // Keep the potentially long assignment and message scans out of keystrokes.
  return p.workers
    .filter((w) => !w.archived)
    .map((w) => {
      const issue = issues.get(w.id)
      const mail = incoming.has(w.id)
      const wait =
        (issue === 'review' ? 'Review pending' : issue ? 'Inbox decision pending' : '') ||
        (busy.has(w.id) || w.run ? 'Owner busy' : '') ||
        (checking.has(w.cwd || p.cwd) ? 'Checkout check running' : '') ||
        (!mail && questions.has(w.id) ? 'Awaiting a reply' : '')
      const ahead = mail ? 'Message ahead' : queued.has(w.id) ? 'Queued work ahead' : ''
      return { id: w.id, wait, ahead, hold: holds.get(w.id) }
    })
}

/**
 * One possible first scheduler pass, in project worker order. Stage numbers
 * always match the editor. Never simulate durations, retries or later rounds.
 * @param {ReturnType<typeof launchQueue>} queue
 * @param {Step[]} steps
 * @param {Capacity} info
 * @param {Scopes} scope
 * @param {number | undefined} [limit]
 * @param {number | string | undefined} [turnLimit]
 */
export function firstTurns(queue, steps, info, scope, limit = info.limit, turnLimit = 0) {
  const owners = new Set(info.owners.map((o) => o.worker.id))
  const numbers = new Map(steps.map((step, i) => [step.id, i + 1]))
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

  const stopped = info.paused
    ? 'Needs project resume'
    : info.connection === 'offline'
      ? 'Offline'
      : info.connection === 'signed-out'
        ? 'Signed out'
        : ''
  const unknown =
    info.connection === 'unknown' ||
    info.active === undefined ||
    limit === undefined ||
    !Number.isSafeInteger(limit) ||
    limit < 0 ||
    typeof turnLimit !== 'number' ||
    !Number.isSafeInteger(turnLimit) ||
    turnLimit < 0 ||
    turnLimit > 1_000_000
  const free = limit && info.active !== undefined ? Math.max(0, limit - info.active) : undefined
  let slots = limit === 0 ? Infinity : (free ?? 0)
  let possible = 0,
    ahead = 0
  const first = new Map()
  /** @type {Row[]} */
  const rows = steps.map((step, index) => {
    const stage = index + 1
    let reason = ''
    if (!owners.has(step.worker)) reason = 'Choose an owner'
    else if (!step.title.trim()) reason = 'Add a stage title'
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
    return row
  })

  // The coordinator appends these assignments behind current work and
  // dispatches at most one turn per idle owner. A queued task may itself
  // be held, so the number of earlier starts is an assumption.
  const reserved = new Set()
  for (const owner of queue) {
    const row = first.get(owner.id)
    const reason = stopped || owner.wait
    if (reason) {
      if (row) row.reason = reason
      continue
    }
    if (owner.ahead) {
      if (row) row.reason = owner.hold || owner.ahead
      if (!unknown && slots > 0 && !owner.hold) {
        ahead++
        slots--
      }
      continue
    }
    if (!row) continue
    const other = pairs.get(row.stage)?.find((n) => reserved.has(n))
    if (current.get(row.stage)?.checking) row.reason = 'Checkout check in progress'
    else if (current.has(row.stage) || other) {
      row.reason = current.has(row.stage) ? 'Files in use · overlap review' : 'Overlaps stage ' + other
      // A conflict awaiting review also holds its declared scope.
      reserved.add(row.stage)
    } else if (unknown) {
      row.state = 'unknown'
      row.reason = 'Availability unknown'
    } else if (turnLimit && possible >= turnLimit) row.reason = 'Mission turn limit'
    else if (!slots) row.reason = 'Needs a free slot'
    else {
      row.state = 'possible'
      row.reason = 'Could start'
      reserved.add(row.stage)
      possible++
      slots--
    }
  }
  return { rows, free, ahead, possible: unknown && !stopped ? undefined : possible }
}
