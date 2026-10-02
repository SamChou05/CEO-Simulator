import { comparableTask, versionedAgent } from '../details/moveEligibility.mjs'
import { queueBlockers } from '../missions/capacityPreview.mjs'

/** @typedef {Pick<import('../types').Snapshot,'accounts'|'online'|'signedIn'>} Connections */
/** @typedef {import('./waits.mjs').Reason} Reason */

/** @param {Connections} snapshot @param {import('../types').Worker} worker @returns {Reason | undefined} */
function accountWait(snapshot, worker) {
  const id = worker.accountId ?? 'default'
  // With a roster, the top-level flags describe *any* account. Without
  // one, older hosts report only Default. Never lend that status to a peer.
  const roster = snapshot.accounts ?? []
  const records = roster.filter((a) => a.id === id)
  const account = records.length === 1 ? records[0] : undefined
  const status = !roster.length && id === 'default' ? snapshot : account
  const name = account?.name && account.name !== id ? account.name + ' (' + id + ')' : id
  // Only the coordinator can verify the binding. Connection health cannot
  // establish ownership, even when the configured account is online.
  if (worker.threadAccountMismatch === true)
    return {
      label: 'Thread account mismatch',
      detail: 'Relay can’t verify this thread for the “' + name + '” account.',
      secondary: { label: 'Open thread', panel: { kind: 'thread', id: worker.id } },
    }
  if (status?.online && status.signedIn) return
  const secondary = { label: 'Connection settings', panel: { kind: 'settings', tab: 'account' } }
  if (!status)
    return {
      label: 'Account unavailable',
      detail: 'Queued until the “' + id + '” account is restored.',
      secondary,
    }
  if (status.online === false)
    return { label: 'Account offline', detail: 'Queued until ' + name + ' reconnects.', secondary }
  if (status.online === true && status.signedIn === false)
    return {
      label: 'Check sign-in',
      detail: 'Relay could not confirm sign-in for ' + name + '. Check the original profile.',
      secondary,
    }
  return { label: 'Checking account', detail: 'Waiting for confirmation from ' + name + '.', routine: true }
}

/**
 * Report one wait per affected queue, on its next assignment or immediate
 * delivery. Do not turn the roster into a list of idle connection warnings.
 * @param {import('./waits.mjs').Project} project
 * @param {Connections | undefined} snapshot
 * @param {Map<string, import('../types').Task>} tasks
 * @param {Map<string,import('./waits.mjs').RunningCheck>} checks
 * @param {import('./waits.mjs').Wait[]} holds
 */
export function accountWaits(project, snapshot, tasks, checks, holds) {
  /** @type {Map<import('../types').Task | import('../types').Message, Reason>} */
  const waits = new Map()
  if (!snapshot || project.demo || project.paused || project.storageHold) return waits
  const { issues, held } = queueBlockers(project.issues)
  const blocked = new Set(issues.keys())
  for (const hold of holds) blocked.add(hold.worker)
  for (const i of project.issues) {
    if (!i.closed) for (const id of i.stop?.questions ?? []) held.add(id)
  }
  const workers = new Map()
  for (const w of project.workers) {
    if (workers.has(w.id)) blocked.add(w.id)
    workers.set(w.id, w)
  }
  const prefs = project.accountRecommendations
  const approved = new Set(prefs?.order?.map((a) => a.id))
  // Index possible recipients only. Current queues, settings, quota and
  // checkout conflicts are compared when the developer opens the picker.
  const recipients =
    approved.size &&
    prefs?.order.length === approved.size &&
    Number.isSafeInteger(prefs.revision) &&
    prefs.revision > 0 &&
    tasks.size === project.tasks.length &&
    workers.size === project.workers.length
      ? project.workers.filter((w) => versionedAgent(w) && approved.has(w.accountId ?? 'default'))
      : []
  const heads = new Map()
  for (const task of project.tasks) {
    if (task.status === 'working' || task.status === 'blocked') blocked.add(task.worker)
    if (task.status === 'queued' && !heads.has(task.worker)) heads.set(task.worker, task)
  }
  // Messages arrive newest first. An answer resumes a particular queued
  // assignment and a deferred note alone never triggers a turn.
  const senders = new Set()
  const deliveries = new Map()
  for (const m of project.messages) {
    if (m.dismissed || held.has(m.id)) continue
    if (m.kind === 'question' && m.state !== 'acted') senders.add(m.from)
    if (m.state !== 'sent' || m.failed || m.attempt || m.defer) continue
    if (m.kind === 'question' && m.task) {
      const sender = workers.get(m.from)?.run
      if (sender?.stop && sender.task === m.task) continue
    }
    if (m.resume) {
      const task = tasks.get(m.resume)
      if (task?.worker === m.to && task.status === 'queued' && !task.waitReason) deliveries.set(m.to, task)
    } else deliveries.set(m.to, m)
  }
  for (const w of workers.values()) {
    if (
      !w.id ||
      w.archived ||
      w.queuePaused ||
      w.run ||
      blocked.has(w.id) ||
      checks.has(w.cwd || project.cwd)
    )
      continue
    const head = deliveries.get(w.id) ?? (!senders.has(w.id) && heads.get(w.id))
    if (!head) continue
    const reason = project.activityStale
      ? {
          label: 'Last seen queued',
          detail: 'Waiting for a fresh account status from Relay.',
          routine: true,
        }
      : accountWait(snapshot, w)
    if (!reason) continue
    // Keep the original settings and evidence links. A reply can also name
    // a queued task, but belongs to its receiving conversation.
    if (
      reason.secondary?.panel.kind === 'settings' &&
      !deliveries.has(w.id) &&
      prefs &&
      tasks.get(head.id) === head &&
      typeof head.assignmentVersion === 'string' &&
      head.assignmentVersion.trim() &&
      comparableTask(head) &&
      versionedAgent(w) &&
      (!head.parent || workers.has(tasks.get(head.parent)?.worker)) &&
      recipients.some(
        (peer) => peer.id !== w.id && peer.id !== tasks.get(head.parent)?.worker && !!peer.lead === !!w.lead,
      )
    ) {
      reason.compare = {
        kind: 'task',
        id: head.id,
        compareMove: {
          project: project.id,
          worker: w.id,
          owner: w.missionVersion,
          assignment: head.assignmentVersion,
          revision: prefs.revision,
        },
      }
    }
    waits.set(head, reason)
  }
  return waits
}
