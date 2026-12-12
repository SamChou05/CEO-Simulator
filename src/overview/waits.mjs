import { attentionSignals } from '../attention/signals.mjs'

/** @typedef {import('../types').Project & {usage?:{waits?:Wait[], workers?:{active:boolean}[], limits?:{concurrent:number}}}} Project */
/** @typedef {import('../types').Task} Task */
/** @typedef {import('../types').Message} Message */
/** @typedef {import('../types').Panel} Panel */
/** @typedef {{kind: 'capacity'|'turns'|'peer'|'mission', reason:string, worker:string, root:string, task?:string, message?:string}} Wait */
/** @typedef {{label:string, detail?:string, secondary?:{label:string, panel:Panel}, routine?:boolean}} Reason */
/** @typedef {Reason & {project:Project, worker:string, panel:Panel, key:string, at:number, title:string}} WorkSignal */

/** @param {Wait} hold @returns {Reason} */
function usage(hold) {
  const capacity = hold.kind === 'capacity'
  return {
    label: capacity ? 'Waiting for capacity' : hold.kind === 'peer' ? 'Peer turn limit' : 'Turn limit',
    detail: hold.reason,
    routine: capacity,
    secondary: capacity
      ? { label: 'Usage & limits', panel: { kind: 'usage' } }
      : { label: 'Review budget', panel: { kind: 'usage', id: 'budget:' + hold.root } },
  }
}

/**
 * @param {Project} p
 * @param {Task} task
 * @param {Map<string, Task>} tasks
 * @param {Message | undefined} question
 * @param {Wait | undefined} hold
 * @returns {Reason | undefined}
 */
function waiting(p, task, tasks, question, hold) {
  const { id, worker } = task
  if (task.waitReason)
    return {
      label: 'Checkout blocked',
      detail: task.waitReason,
      secondary: { label: 'Inspect checkout', panel: { kind: 'git', worker } },
    }

  // Cancelled children are reported back to the delegating lead. Other
  // cancelled prerequisites still need a replacement or an explicit skip.
  const pending = []
  for (const key of task.deps) {
    const dep = tasks.get(key)
    if (dep?.status === 'completed' || (dep?.status === 'cancelled' && dep.parent === id)) continue
    if (!dep || dep.status === 'cancelled')
      return {
        label: dep ? 'Prerequisite cancelled' : 'Prerequisite missing',
        detail: dep ? 'Replace or remove “' + dep.title + '”.' : 'One prerequisite is no longer available.',
        secondary: { label: 'Edit prerequisites', panel: { kind: 'task', id, tab: 'edit' } },
      }
    pending.push(dep)
  }
  if (pending.length)
    return {
      label: 'Waiting on work',
      detail: 'Waiting for ' + pending.map((dep) => '“' + dep.title + '”').join(', ') + '.',
      routine: true,
      secondary: { label: 'Open prerequisite', panel: { kind: 'task', id: pending[0].id } },
    }

  const run = p.workers.find((w) => w.id === worker)?.run
  if (run?.checking && run.task === id)
    return {
      label: 'Checking code',
      detail: 'Verifying prerequisite commits in the receiving checkout.',
      routine: true,
    }
  if (hold) return usage(hold)
  if (question) {
    const recipient = p.workers.find((w) => w.id === question.to)
    return {
      label: question.state === 'sent' ? 'Awaiting delivery' : 'Waiting for reply',
      detail: (recipient?.name || 'Teammate') + ' · ' + question.text,
      routine: true,
      secondary: { label: 'Open question', panel: { kind: 'message', id: question.id } },
    }
  }
}

/**
 * Project-local IDs can overlap across repositories and between tasks and messages.
 * Keep the primary evidence link even when the next action lives in another panel.
 * @param {Project[]} projects @param {number} now @returns {WorkSignal[]}
 */
export function workSignals(projects, now) {
  /** @type {{signal:WorkSignal,rank:number,due?:number}[]} */
  const rows = []
  for (const project of projects) {
    const { urgent } = attentionSignals([project], now)
    const alerts = new Map(urgent.filter((a) => a.panel.kind === 'task').map((a) => [a.panel.id, a]))
    const open = project.issues.filter((i) => !i.closed)
    const claimedTasks = new Set(open.map((i) => i.task))
    // A single interrupted turn can leave several deliveries unconfirmed.
    // Older snapshots provide just the primary message.
    const claimedMessages = new Set(open.flatMap((i) => [i.message, ...(i.deliveries ?? [])]))
    const decisions = new Set(open.map((i) => i.id))
    const tasks = new Map(project.tasks.map((t) => [t.id, t]))
    const waits = project.usage?.waits
    const holds = Array.isArray(waits) ? waits : []
    const byTask = new Map(holds.map((h) => [h.task, h]))
    const byMessage = new Map(holds.map((h) => [h.message, h]))

    // A usage hold can cover both an assignment and the reply resuming it.
    // The coordinator also emits a single synthetic decision per held budget.
    for (const hold of holds) {
      if (hold.kind !== 'capacity' && decisions.has('budget:' + hold.root)) {
        if (hold.task) claimedTasks.add(hold.task)
        if (hold.message) claimedMessages.add(hold.message)
      }
      if (hold.task && hold.message) claimedMessages.add(hold.message)
    }

    /** @type {Map<string, Message>} */
    const questions = new Map()
    const reported = new Set()
    for (const m of project.messages) {
      if (m.dismissed || m.state === 'acted') continue
      const source =
        m.kind === 'question' && m.task && tasks.get(m.task)?.worker === m.from ? m.task : undefined
      if (claimedMessages.has(m.id)) {
        if (source) reported.add(source)
        continue
      }
      const attempt = m.attempts?.at(-1)
      const failure =
        attempt &&
        m.attempt === attempt.id &&
        attempt.worker === m.to &&
        ['failed', 'interrupted'].includes(attempt.status)
          ? attempt
          : undefined
      const hold = byMessage.get(m.id)
      const reason =
        m.failed || failure
          ? {
              label:
                failure?.status === 'interrupted'
                  ? 'Message interrupted'
                  : m.state === 'received' && failure
                    ? 'Message turn failed'
                    : 'Delivery failed',
              detail: failure?.reason || 'Check the recipient’s thread before resending.',
              secondary: { label: 'Open thread', panel: { kind: 'thread', id: m.to } },
            }
          : hold?.worker === m.to && m.state === 'sent'
            ? usage(hold)
            : undefined
      if (!reason) {
        if (source) questions.set(source, m)
        continue
      }
      if (source) reported.add(source)
      const signal = {
        project,
        worker: m.to,
        title: m.text,
        ...reason,
        panel: { kind: 'message', id: m.id },
        key: JSON.stringify([project.id, 'message', m.id]),
        at: failure?.endedAt ?? m.at,
      }
      rows.push({ signal, rank: reason.routine ? 3 : m.failed || failure ? 0 : 2 })
    }

    for (const task of project.tasks) {
      const { id, worker, title, status } = task
      if (claimedTasks.has(id)) continue
      const alert = alerts.get(id)
      const stopped = status === 'failed' || status === 'interrupted'
      const attempt = task.attempts?.at(-1)
      const failure = stopped && attempt?.status === status && attempt.worker === worker ? attempt : undefined
      /** @type {Reason | undefined} */
      let reason
      if (stopped || status === 'blocked') {
        reason = {
          label: stopped && alert ? alert.label : 'Blocked',
          detail: failure?.reason || 'Check the last turn before continuing.',
          secondary: { label: 'Open thread', panel: { kind: 'thread', id: worker } },
        }
      } else if (status === 'waiting' || status === 'queued') {
        const hold = byTask.get(id)
        reason = waiting(project, task, tasks, questions.get(id), hold?.worker === worker ? hold : undefined)
        // The delivery row already explains the peer wait. Preserve any
        // independent checkout, prerequisite or deadline evidence.
        if (!reason && !reported.has(id)) {
          if (project.paused)
            reason = {
              label: 'Queue paused',
              detail: 'Resume the project queue to allow new starts.',
              routine: true,
            }
          else if (status === 'waiting')
            reason = {
              label: 'Waiting',
              detail: 'Waiting for the scheduler to release this task.',
              routine: true,
            }
        }
      }
      if (alert && !task.waitReason && (!reason || reason.routine))
        reason = { ...reason, label: alert.label, detail: reason?.detail || task.expected, routine: false }
      if (!reason) continue
      const signal = {
        project,
        worker,
        title,
        ...reason,
        panel: { kind: 'task', id },
        key: JSON.stringify([project.id, 'task', id]),
        at: failure?.endedAt ?? task.at,
      }
      rows.push({ signal, rank: reason.routine ? 3 : (alert?.rank ?? 2), due: alert?.due })
    }
  }

  return rows
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (a.due ?? Infinity) - (b.due ?? Infinity) ||
        a.signal.at - b.signal.at ||
        a.signal.key.localeCompare(b.signal.key),
    )
    .map((row) => row.signal)
}
