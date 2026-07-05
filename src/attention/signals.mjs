/** @typedef {import('../types').Project} Project */
/** @typedef {import('../types').Worker} Worker */
/** @typedef {import('../types').Task} Task */
/** @typedef {import('../types').Panel} Panel */
/** @typedef {{key: string, project: Project, worker: string, label: string, title: string, detail?: string, panel: Panel, at: number, due?: number, rank: number}} Urgent */

const hour = 60 * 60 * 1000

/** @param {Project} project @param {string} worker */
export const threadKey = (project, worker) => JSON.stringify([project.id, worker])

/** @param {import('../types').Issue} issue */
export function isPermission(issue) {
  return issue.kind === 'permission' || issue.kind === 'approval'
}

// Relay doesn't currently require a due date. Accept explicit timestamps from
// snapshots that have them, never infer urgency from prompt text or task age.
/** @param {Task & {dueAt?: number|string, deadline?: number|string, deadlineAt?: number|string}} task */
export function deadline(task) {
  const value = task.dueAt ?? task.deadlineAt ?? task.deadline
  const at = typeof value === 'string' ? Date.parse(value) : value
  return at && Number.isFinite(at) ? at : undefined
}

/** @param {Task & {urgent?: boolean, priority?: string}} task */
function priority(task) {
  return task.urgent || task.priority === 'urgent' || task.priority === 'critical'
}

/** @param {Task} task @param {number | undefined} due @param {number} now */
function reasonFor(task, due, now) {
  if (task.status === 'failed') return 'Failed'
  if (task.status === 'interrupted') return 'Interrupted'
  if (task.waitReason) return 'Checkout blocked'
  if (task.status === 'blocked') return 'Blocked'
  if (due && due <= now) return 'Overdue'
  if (due && due <= now + hour) return 'Due soon'
  return priority(task) ? 'Urgent' : ''
}

/**
 * Every open issue has its own review path, regardless of the owner's
 * visibility. Add actionable work only if an issue doesn't already cover it.
 * @param {Project[]} projects
 * @param {number} now
 */
export function attentionSignals(projects, now) {
  /** @type {Urgent[]} */
  const urgent = []
  /** @type {Map<string, string>} */
  const required = new Map()
  let nextWake = Infinity
  for (const project of projects) {
    const open = project.issues.filter((i) => !i.closed)
    const claimedTasks = new Set(open.map((i) => i.task))
    const claimedMessages = new Set(open.flatMap((i) => i.deliveries ?? [i.message]))
    for (const issue of open) {
      const key = threadKey(project, issue.worker)
      if (isPermission(issue)) required.set(key, 'Permission pending')
      if (!required.has(key)) required.set(key, 'Decision pending')
    }

    // Relay records prioritization as an activity, not a permanent task
    // attribute. Only the current head of each ready queue can qualify.
    const queues = new Set()
    for (const task of project.tasks) {
      if (task.status === 'completed' || task.status === 'cancelled') continue
      const due = deadline(task)
      if (due && due - hour > now) nextWake = Math.min(nextWake, due - hour)
      else if (due && due > now) nextWake = Math.min(nextWake, due)
      const failed = task.status === 'failed' || task.status === 'interrupted'
      let reason = reasonFor(task, due, now)
      if (task.status === 'queued' && !queues.has(task.worker)) {
        queues.add(task.worker)
        const latest = project.events.find((e) => e.kind === 'task' && e.ref === task.id)
        if (!reason && latest?.text.endsWith('” to the front of the queue')) reason = 'Prioritized'
      }
      if (!reason) continue
      const key = threadKey(project, task.worker)
      if (!required.has(key)) required.set(key, reason)
      if (claimedTasks.has(task.id)) continue
      urgent.push({
        key: JSON.stringify([project.id, 'task', task.id]),
        project,
        worker: task.worker,
        label: reason,
        title: task.title,
        detail: task.waitReason || (failed && task.attempts?.at(-1)?.reason) || task.expected,
        panel: { kind: 'task', id: task.id },
        at: task.at,
        due,
        rank: failed ? 0 : due && due <= now + hour ? 1 : 2,
      })
    }

    for (const m of project.messages) {
      if (!m.failed || m.dismissed || m.state === 'acted') continue
      const key = threadKey(project, m.to)
      if (!required.has(key)) required.set(key, 'Delivery failed')
      if (claimedMessages.has(m.id)) continue
      urgent.push({
        key: JSON.stringify([project.id, 'message', m.id]),
        project,
        worker: m.to,
        label: 'Delivery failed',
        title: m.text,
        detail: m.remaining,
        panel: { kind: 'message', id: m.id },
        at: m.at,
        rank: 0,
      })
    }
  }
  urgent.sort(
    (a, b) =>
      Number(!!a.project.demo) - Number(!!b.project.demo) ||
      a.rank - b.rank ||
      (a.due ?? Infinity) - (b.due ?? Infinity) ||
      a.at - b.at ||
      a.key.localeCompare(b.key),
  )
  return { required, urgent, nextWake }
}

/** @param {Array<{id:string,at:number}>} items */
function latest(items) {
  let at = 0
  const ids = []
  for (const item of items) {
    if (item.at > at) {
      at = item.at
      ids.length = 0
    }
    if (item.at === at) ids.push(item.id)
  }
  return [items.length, at, ...ids.sort()]
}

/**
 * Compare identities as well as timestamps. A new message may share a
 * millisecond with the last one. Streaming deltas on the same reply, command
 * output, and the user's own chat edits should leave a quiet thread alone.
 * @param {Project} p @param {Worker} w
 */
function marker(p, w) {
  const tasks = p.tasks.filter((t) => t.worker === w.id)
  return JSON.stringify([
    latest(w.chat.filter((c) => c.role !== 'user')),
    latest(p.messages.filter((m) => m.to === w.id && !m.dismissed)),
    // An acknowledgment can answer a question without creating a chat entry.
    latest(
      p.messages.filter((m) => (m.to === w.id || m.from === w.id) && m.state === 'acted' && !m.actedByUser),
    ),
    latest(p.notes.filter((n) => n.worker === w.id && n.decision)),
    latest(p.issues.filter((i) => i.worker === w.id)),
    latest(tasks),
    latest(tasks.filter((t) => t.status === 'completed')),
  ])
}

/** @typedef {{project: string, worker: string, until: number|null, marker: string, at: number, events: string[]}} Quiet */
const wakeEvents = new Set([
  'decision',
  'issue',
  'error',
  'failed',
  'interrupted',
  'warning',
  'deadline',
  'reply',
])

/** @param {Project} p @param {Worker} w @param {number|null} until @param {number} now @returns {Quiet} */
export function quietThread(p, w, until, now) {
  // Only store IDs, counters, and times. Never put message bodies or approval
  // details in local preferences. Keep same-tick event IDs for the bounded log.
  const events = p.events
    .filter((e) => e.worker === w.id && e.at >= now && wakeEvents.has(e.kind))
    .map((e) => e.id)
  return { project: p.id, worker: w.id, until, marker: marker(p, w), at: now, events }
}

/** @param {string} text @returns {Quiet[]} */
export function readQuiet(text) {
  try {
    const data = JSON.parse(text || '[]')
    return Array.isArray(data)
      ? data.filter(
          (q) =>
            q &&
            typeof q.project === 'string' &&
            typeof q.worker === 'string' &&
            (q.until === null || Number.isFinite(q.until)) &&
            typeof q.marker === 'string' &&
            Number.isFinite(q.at) &&
            Array.isArray(q.events) &&
            q.events.every(/** @param {unknown} id */ (id) => typeof id === 'string'),
        )
      : []
  } catch {
    return []
  }
}

/** @param {Project[]} projects @param {Quiet[]} saved @param {number} now */
export function attentionState(projects, saved, now) {
  const { required, urgent, nextWake } = attentionSignals(projects, now)
  let wakeAt = nextWake
  /** @type {Map<string,Quiet>} */
  const quiet = new Map()
  const keep = saved.filter((q) => {
    if (q.until !== null && q.until <= now) return false
    const p = projects.find((p) => p.id === q.project)
    // A sidebar or a standalone detail may be given just a subset of projects.
    if (!p) return true
    const w = p.workers.find((w) => w.id === q.worker)
    if (!w || w.archived) return false
    const key = threadKey(p, w.id)
    if (required.has(key) || marker(p, w) !== q.marker) return false
    if (
      p.events.some(
        (e) => e.worker === w.id && e.at >= q.at && wakeEvents.has(e.kind) && !q.events.includes(e.id),
      )
    )
      return false
    quiet.set(key, q)
    if (q.until !== null) wakeAt = Math.min(wakeAt, q.until)
    return true
  })
  return { required, urgent, quiet, keep, wakeAt }
}

/** @param {string} text @param {number} now */
export function visitTime(text, now) {
  const at = Number(text)
  return Number.isSafeInteger(at) && at > 0 && at <= now ? at : 0
}

/**
 * Project the shared thread state after evaluating wake-ups across the whole
 * snapshot. Never write these filtered preferences back to browser storage.
 * @param {Project[]} projects
 * @param {Project} active
 * @param {{quiet: Map<string, Quiet>, urgent: Urgent[]}} state
 */
export function attentionScope(projects, active, state) {
  const visible = projects.filter((p) => (active.demo ? p.demo && p.id === active.id : !p.demo))
  const ids = new Set(visible.map((p) => p.id))
  // Keep the existing workspace timestamp for live repositories. A demo has
  // its own timeline, even when it's the only project in the snapshot.
  const visitKey = 'relay:attention:visit:v1' + (active.demo ? ':demo:' + active.id : '')
  return {
    projects: visible,
    visitKey,
    quiet: new Map([...state.quiet].filter(([, q]) => ids.has(q.project))),
    urgent: state.urgent.filter((item) => ids.has(item.project.id)),
  }
}
