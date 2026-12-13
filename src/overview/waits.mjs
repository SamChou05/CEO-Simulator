import { reservationCheckout } from '../../server/worker-location.mjs'
import { queueHints, taskQueueReview } from '../taskQueue.mjs'
import { accountWaits } from './accountWaits.mjs'
import { attentionSignals } from '../attention/signals.mjs'
import { delegatedWait } from '../attention/delegatedWait.mjs'
import { identifier } from '../../server/attempt-evidence.mjs'
import { messagePairs } from '../../server/message-pairs.mjs'
import { pausedRecipientIndex } from '../../server/paused-recipient.mjs'

/** @typedef {import('../types').Project & {usage?:{waits?:Wait[], workers?:{active:boolean}[], limits?:{concurrent:number}}}} Project */
/** @typedef {import('../types').Task} Task */
/** @typedef {import('../types').Message} Message */
/** @typedef {import('../types').Panel} Panel */
/** @typedef {{task:string, run:import('../checks/types').CheckRun}} RunningCheck */
/** @typedef {{kind: 'capacity'|'turns'|'peer'|'mission', reason:string, worker:string, root:string, task?:string, message?:string}} Wait */
/** @typedef {{id:string, question:string, sender:string, byUser:boolean}} PendingReply */
/** @typedef {{label:string, detail?:string, secondary?:{label:string, panel:Panel}, compare?: Panel, reply?:PendingReply, peerWait?:{question:string,reply?:string,byUser?:boolean}, routine?:boolean}} Reason */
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

// Only a single pending return delivery can replace the thread shortcut.
// Never choose between batched answers by recency or pair them by name.
/**
 * @param {Project} p
 * @param {Set<string | undefined>} claimed
 * @param {Map<string | undefined, Wait>} holds
 * @param {Map<string | undefined, unknown>} alerts
 */
function queueContext(p, claimed, holds, alerts) {
  const paused = pausedRecipientIndex(p)
  const workers = new Map()
  const names = new Map()
  for (const w of p.workers) {
    if (!workers.has(w.id)) workers.set(w.id, w)
    names.set(w.name, (names.get(w.name) ?? 0) + 1)
  }
  // Paused queues and account waits share one lazy, project-local index.
  let pair
  /** @param {Message} m @returns {PendingReply | undefined} */
  function reply(m) {
    if (
      claimed.has(m.id) ||
      claimed.has(m.replyTo) ||
      holds.has(m.id) ||
      m.actedAt != null ||
      m.result != null ||
      typeof m.text !== 'string' ||
      !m.text.trim() ||
      ![m.id, m.replyTo, m.resume, m.from, m.to].every(identifier)
    )
      return
    pair ??= messagePairs(p)
    const links = pair(m)
    if (links?.reply !== m || !links.question || links.request?.id !== m.resume) return
    const name = workers.get(m.from)?.name
    if (typeof name !== 'string' || !name.trim()) return
    const sender = names.get(name) > 1 ? name + ' (' + m.from + ')' : name
    return {
      id: m.id,
      question: links.question.id,
      sender,
      byUser: !!(m.createdByUser || links.question.actedByUser),
    }
  }

  const replies = new Map()
  // A previous question can still be held independently of its answer.
  /** @param {Message} m */
  const accountReply = (m) => (holds.has(m.replyTo) ? undefined : reply(m))
  const context = { paused, workers, replies, accountReply }
  if (p.demo || p.activityStale || p.storageHold || !p.workers.some((w) => w.queuePaused)) return context

  for (const m of p.messages) {
    if (!m.resume || m.state !== 'sent' || m.dismissed) continue
    const recipient = paused(m)
    if (!recipient || recipient.threadAccountMismatch) continue
    const duplicate = replies.has(m.resume)
    replies.set(m.resume, undefined)
    if (
      duplicate ||
      alerts.has(m.resume) ||
      typeof m.resumeVersion !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(m.resumeVersion)
    )
      continue
    const link = reply(m)
    if (!link) continue
    replies.set(m.resume, {
      id: link.id,
      peerWait: { question: link.question, reply: link.id, byUser: link.byUser },
      detail: link.byUser ? 'You replied on behalf of ' + link.sender : 'Reply from ' + link.sender,
    })
  }
  return context
}

/**
 * @param {Project} p
 * @param {Task} task
 * @param {Map<string, Task>} tasks
 * @param {Message | undefined} question
 * @param {Wait | undefined} hold
 * @param {RunningCheck | undefined} check
 * @param {ReturnType<typeof queueContext>} queue
 * @returns {Reason | undefined}
 */
function waiting(p, task, tasks, question, hold, check, queue) {
  const { id, worker } = task
  const shared = delegatedWait(p, task)
  if (shared)
    return {
      label: 'Shared files',
      detail: shared.text + ' · ' + shared.blocker.title,
      routine: true,
      secondary: { label: 'Open blocking task', panel: shared.panel },
    }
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
  if (check?.task === id)
    return {
      label: 'Check running',
      detail: check.run.name,
      routine: true,
      secondary: { label: 'View check', panel: { kind: 'task', id, tab: 'checks', source: check.run.id } },
    }
  if (pending.length)
    return {
      label: 'Waiting on work',
      detail: 'Waiting for ' + pending.map((dep) => '“' + dep.title + '”').join(', ') + '.',
      routine: true,
      secondary: { label: 'Open prerequisite', panel: { kind: 'task', id: pending[0].id } },
    }

  const owner = queue.workers.get(worker)
  const run = owner?.run
  if (run?.checking && run.task === id) {
    if (task.requireCheck)
      return {
        label: 'Verifying check',
        detail: task.codeDeps?.length
          ? 'Verifying prerequisite commits and the required check before starting.'
          : 'Confirming the recorded check still matches this checkout.',
        routine: true,
        secondary: { label: 'View check', panel: { kind: 'task', id, tab: 'checks' } },
      }
    return {
      label: 'Checking code',
      detail: 'Verifying prerequisite commits in the receiving checkout.',
      routine: true,
    }
  }
  if (hold) return usage(hold)
  if (check && task.status === 'queued' && !p.paused && !owner?.queuePaused)
    return {
      label: 'Waiting for check',
      detail: 'A check is running in this checkout · ' + check.run.name,
      routine: true,
      secondary: {
        label: 'View check',
        panel: { kind: 'task', id: check.task, tab: 'checks', source: check.run.id },
      },
    }
  if (question) {
    const peerWait = { question: question.id }
    const recipient = queue.paused(question)
    if (recipient)
      return {
        label: 'Recipient queue paused',
        peerWait,
        detail: recipient.name + ' · ' + question.text,
        routine: true,
        secondary: { label: 'Open recipient', panel: { kind: 'thread', id: recipient.id } },
      }
    return {
      label: question.state === 'sent' ? 'Awaiting delivery' : 'Waiting for reply',
      peerWait,
      detail: (queue.workers.get(question.to)?.name || 'Teammate') + ' · ' + question.text,
      routine: true,
      secondary: { label: 'Open question', panel: { kind: 'message', id: question.id } },
    }
  }
  if (owner?.queuePaused) {
    const reply = queue.replies.get(id)
    const detail = reply
      ? reply.detail + (p.paused ? '.' : ' · Resume the agent queue from the receipt.')
      : taskQueueReview(p, owner, task)
        ? 'Review and resume ' + owner.name + '’s queue from this task.'
        : 'Open ' + owner.name + ' to resume.'
    return {
      label: 'Agent queue paused',
      ...(reply && { peerWait: reply.peerWait }),
      detail: detail + (p.paused ? ' The project queue is also paused.' : ''),
      routine: true,
      secondary: reply
        ? { label: 'Open reply', panel: { kind: 'message', id: reply.id } }
        : { label: 'Open thread', panel: { kind: 'thread', id: worker } },
    }
  }
}

/**
 * Project-local IDs can overlap across repositories and between tasks and messages.
 * Keep the primary evidence link even when the next action lives in another panel.
 * @param {Project[]} projects @param {number} now
 * @param {import('./accountWaits.mjs').Connections} [snapshot]
 * @returns {WorkSignal[]}
 */
export function workSignals(projects, now, snapshot) {
  /** @type {{signal:WorkSignal,rank:number,due?:number}[]} */
  const rows = []
  // A local display alias can wrap the project. Require the same live
  // records when the caller also supplied the full workspace snapshot.
  const current = new Map()
  for (const p of snapshot?.projects ?? projects) current.set(p.id, current.has(p.id) ? undefined : p)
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
    const hints = queueHints(project.tasks)
    // A local command locks its checkout. A later verification reserves a
    // turn slot only for the assignment whose evidence is being checked.
    const checkouts = new Map(project.workers.map((w) => [w.id, reservationCheckout(project, w)]))
    /** @type {Map<string, RunningCheck>} */
    const checks = new Map()
    for (const task of project.tasks) {
      if (task.status !== 'waiting' || !task.requireCheck || !Array.isArray(task.checkRuns)) continue
      const run = task.checkRuns.at(-1)
      if (
        run?.status === 'running' &&
        run.worker === task.worker &&
        run.cwd &&
        run.cwd === checkouts.get(task.worker)
      )
        checks.set(run.cwd, { task: task.id, run })
    }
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

    const queue = queueContext(project, claimedMessages, byMessage, alerts)
    const live = current.get(project.id)
    const sameQueue =
      live &&
      !live.activityStale &&
      !live.storageHold &&
      !live.paused &&
      !live.demo &&
      live.tasks === project.tasks &&
      live.messages === project.messages &&
      live.workers === project.workers &&
      live.issues === project.issues &&
      live.usage === project.usage
    const connections = accountWaits(
      project,
      snapshot,
      tasks,
      checks,
      holds,
      sameQueue ? queue.accountReply : undefined,
    )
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
            : connections.get(m)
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
        ...(source && reason.routine && { peerWait: { question: m.id } }),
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
        const cwd = checkouts.get(worker)
        reason = waiting(
          project,
          task,
          tasks,
          questions.get(id),
          hold?.worker === worker ? hold : undefined,
          cwd ? checks.get(cwd) : undefined,
          queue,
        )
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
          else {
            reason = connections.get(task)
            if (alert && reason)
              reason = {
                ...reason,
                label: alert.label,
                detail: reason.label + ' · ' + reason.detail,
                routine: false,
              }
          }
        }
      }
      if (alert && !task.waitReason && (!reason || reason.routine))
        reason = { ...reason, label: alert.label, detail: reason?.detail || task.expected, routine: false }
      if (!reason) continue
      const signal = {
        project,
        worker,
        title: hints.has(task) ? hints.get(task) + ' · ' + title : title,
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
