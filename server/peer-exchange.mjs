import { identifier } from './attempt-evidence.mjs'
import { uniqueWorker } from './worker-location.mjs'

/** @template {{id: string}} T @param {T[]} rows @param {string | undefined} key */
function unique(rows, key) {
  if (!identifier(key)) return
  const matches = rows.filter((row) => row.id === key)
  if (matches.length === 1) return matches[0]
}

/** @typedef {import('../src/types').Issue & {peerQuestion?: boolean, request?: unknown, op?: string}} Issue */

/** @param {Issue} issue */
export function openPeerIssue(issue) {
  return !issue.closed && issue.kind === 'question' && issue.peerQuestion === true
}

// Map already has unique messages and workers indexed. Keep the same
// escalation rules there without scanning every receipt for each row.
export function receivedQuestion(q) {
  return (
    q?.kind === 'question' &&
    q.state === 'received' &&
    !q.dismissed &&
    !q.failed &&
    q.withdrawnAt == null &&
    q.actedAt == null &&
    q.result === undefined &&
    q.from !== q.to
  )
}

export function matchesPeerIssue(issue, q, task) {
  return (
    openPeerIssue(issue) &&
    issue.request == null &&
    !issue.op &&
    issue.message === q.id &&
    issue.worker === q.from &&
    issue.task === q.task &&
    (q.task == null ||
      (task?.id === q.task &&
        task.worker === q.from &&
        task.status !== 'completed' &&
        task.status !== 'cancelled'))
  )
}

// The Inbox cue is narrower than the ability to post a reply. In
// particular, an active delivery can still return an answer on its own.
// Both readers check uniqueness and ownership in their respective indexes.
export function visibleEscalation(issue, m, task, recipient) {
  const received = m.receivedAt ?? m.at
  const deliveries = recipient?.run?.deliveries
  return (
    recipient &&
    [issue.id, m.id, m.from, m.to].every(identifier) &&
    (m.task == null || identifier(m.task)) &&
    receivedQuestion(m) &&
    !m.replyTo &&
    !m.resume &&
    recipient.run?.delivery !== m.id &&
    (deliveries == null || (Array.isArray(deliveries) && !deliveries.includes(m.id))) &&
    !(m.attempt && recipient.run?.key === m.attempt) &&
    matchesPeerIssue(issue, m, task) &&
    Number.isFinite(issue.at) &&
    issue.at >= received &&
    received >= m.at &&
    (!task || (task.at <= m.at && !!task.title?.trim()))
  )
}

// The specialist can already be working on something else. Neither endpoint's
// current turn, queue, private instructions or chat defines this exchange.
/** @param {import('../src/types').Worker} w */
export function peerEndpoint(w) {
  return [w.id, w.name, w.role, w.lead, w.profileRevision, w.provider, w.accountId, w.codex, w.cwd, w.branch]
}

// Both the receipt and the Inbox must resolve the same exchange before
// accepting an answer. Never infer either participant from a display name.
/** @param {import('../src/types').Project} p @param {string | undefined} messageId */
export function peerExchange(p, messageId) {
  const q = unique(p.messages, messageId)
  if (!q || !receivedQuestion(q)) return
  const asker = uniqueWorker(p, q.from)
  const specialist = uniqueWorker(p, q.to)
  if (!asker || !specialist || asker.archived || specialist.archived) return
  const task = q.task == null ? undefined : unique(p.tasks, q.task)
  if (q.task != null && task?.worker !== asker.id) return

  const open = p.issues.filter((i) => !i.closed && i.peerQuestion && i.message === q.id)
  // A receipt can also be answered before a specialist's turn ends.
  if (!open.length) return { question: q, asker, specialist, task }
  const [issue] = open
  if (open.length !== 1 || unique(p.issues, issue.id) !== issue || !matchesPeerIssue(issue, q, task)) return
  return { question: q, asker, specialist, task, issue }
}
