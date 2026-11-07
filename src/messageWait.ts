import { accountPattern } from '../server/accounts/routing.mjs'
import { identifier } from '../server/attempt-evidence.mjs'
import { messagePairs } from '../server/message-pairs.mjs'
import { accountWait, type Connections } from './overview/accountWaits.mjs'
import { workSignals, type WorkSignal } from './overview/waits.mjs'
import { unique, uniqueById } from './records'
import { turnAccounts } from './TurnSettings'
import type { Message, Project, Snapshot, Task, Worker } from './types'
import { accountLabels } from './work/threadAccount'

// A draft has no queue position. Check just the selected recipient and never
// borrow an earlier message's wait or send the draft text to the coordinator.
export function questionAccount(p: Project, worker: Worker, snapshot?: Snapshot) {
  const id = worker.accountId ?? 'default'
  if (
    !snapshot ||
    unique(snapshot.projects, p.id) !== p ||
    p.demo ||
    p.paused ||
    p.storageHold ||
    p.activityStale ||
    worker.archived ||
    worker.run ||
    worker.queuePaused ||
    worker.provider === 'claude' ||
    typeof id !== 'string' ||
    !accountPattern.test(id) ||
    unique(p.workers, worker.id) !== worker
  )
    return
  const records = (snapshot.accounts ?? []).filter((a) => a.id === id)
  if (records.length > 1) return
  const wait = accountWait(snapshot, worker, records)
  if (!wait?.secondary || wait.routine) return
  const profile = accountLabels(p, turnAccounts(snapshot)).get(worker)
  return {
    id,
    label: wait.label,
    link: wait.secondary,
    name: profile.name ?? id,
    changed: profile.profile?.accountChanged,
  }
}

// Exclude grouped and assignment-bound records even if a partial snapshot
// lacks their usual deferred or reply flags.
export function standaloneDelivery(m: Message) {
  return (
    (m.kind === 'message' || m.kind === 'handoff') &&
    m.replyTo == null &&
    m.resume == null &&
    m.updateId == null &&
    m.noteSource == null &&
    m.missionQuestion == null
  )
}

// A standing rule can change or disappear after a completion. A one-time
// update must still match the exact choice on the completed assignment.
export function completionSource(m: Message, task?: Task) {
  if (
    m.kind !== 'message' ||
    m.createdByUser ||
    ('peerSent' in m && m.peerSent) ||
    !standaloneDelivery(m) ||
    !identifier(m.completionRule) ||
    !identifier(m.task) ||
    ![m.fromAccount, m.toAccount].every((id) => typeof id === 'string' && accountPattern.test(id)) ||
    task?.status !== 'completed' ||
    task.id !== m.task ||
    task.worker !== m.from
  )
    return
  const choice = task.completionUpdate
  if (m.oneTime === undefined && choice === undefined) return 'Standing'
  if (
    m.oneTime === true &&
    choice?.mode === 'once' &&
    choice.id === m.completionRule &&
    choice.from === m.from &&
    choice.to === m.to &&
    choice.fromAccount === m.fromAccount &&
    choice.toAccount === m.toAccount
  )
    return 'OneTime'
}

// Use one Overview projection per open panel, only if a pending message
// needs it. Account waits belong to the exact queue head, even in a filtered
// mission. A reply resuming a task must also match its question receipt.
export function deliveryConnections(p: Project, snapshot?: Connections) {
  function index(snapshot: Connections) {
    const messages = new Map<string, WorkSignal>()
    const tasks = new Map<string, WorkSignal>()
    for (const row of workSignals([p], Date.now(), snapshot)) {
      if (row.panel.kind === 'message' && row.panel.id) messages.set(row.panel.id, row)
      if (row.panel.kind === 'task' && row.reply) tasks.set(row.reply.id, row)
    }
    const workers = new Map(uniqueById(p.workers).map((w) => [w.id, w]))
    return { messages, tasks, workers, pair: messagePairs(p) }
  }
  let queue: ReturnType<typeof index> | undefined
  const current =
    snapshot &&
    !p.demo &&
    !p.paused &&
    !p.activityStale &&
    !p.storageHold &&
    (!snapshot.projects || unique(snapshot.projects, p.id) === p)
  return (m: Message) => {
    if (
      !current ||
      !snapshot ||
      m.state !== 'sent' ||
      m.receivedAt != null ||
      m.actedAt != null ||
      m.result != null ||
      m.attempts?.length ||
      m.failed ||
      m.dismissed ||
      m.defer ||
      m.attempt ||
      m.withdrawnAt != null ||
      m.deliveryHold != null ||
      m.reservedFor != null ||
      m.from === m.to ||
      ![p.id, m.id, m.to].every(identifier)
    )
      return
    queue ??= index(snapshot)
    const recipient = queue.workers.get(m.to)
    if (!recipient || recipient.effortHold) return
    const personal = m.kind === 'question' && m.createdByUser === true && m.from == null
    // An absent sender alone is not evidence that the developer sent it.
    const direct = m.from == null && m.createdByUser === true && m.task == null && standaloneDelivery(m)
    if (!personal && !direct && (!m.from || !identifier(m.from) || !queue.workers.has(m.from))) return
    const links = queue.pair(m)
    if (!links) return
    if (m.resume || m.replyTo) {
      const question = links.question
      if (!question || question.failed || links.reply !== m || question.task !== m.resume) return
    } else if (m.task && (personal || links.origin?.worker !== m.from)) return
    const wait = (m.resume ? queue.tasks : queue.messages).get(m.id)
    if (
      !wait?.secondary ||
      wait.worker !== m.to ||
      (m.resume &&
        (wait.panel.kind !== 'task' || wait.panel.id !== m.resume || wait.reply?.question !== m.replyTo))
    )
      return
    const account = recipient.accountId ?? 'default'
    const profiles = (snapshot.accounts ?? []).filter((a) => a.id === account)
    if (!identifier(account) || profiles.length > 1) return
    // Overview can headline an overdue task or a priority change. Keep
    // that ranking out of the delivery status and its recovery button.
    const reason = accountWait(snapshot, recipient, profiles)
    if (!reason?.secondary || reason.routine) return
    const { panel } = wait.secondary
    const target = reason.secondary.panel
    if (
      target.kind === 'thread'
        ? panel.kind !== 'thread' || panel.id !== target.id
        : panel.kind !== 'settings' || panel.tab !== 'account'
    )
      return
    return {
      key: JSON.stringify([p.id, m.id, m.from, m.to, m.replyTo, m.resume, account, reason.label, panel]),
      owner: recipient.name,
      label: reason.label,
      detail: reason.detail,
      link: reason.secondary,
      guidance: personal
        ? 'Your question is queued. No need to send it again.'
        : m.resume
          ? 'The answer is already linked. The original task is waiting on its account. No forwarding needed.'
          : m.replyTo
            ? 'The answer is already linked. No forwarding needed.'
            : undefined,
    }
  }
}

export type DeliveryConnection = ReturnType<ReturnType<typeof deliveryConnections>>
