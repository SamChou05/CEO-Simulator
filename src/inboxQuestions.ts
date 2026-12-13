import { matchesPeerIssue, openPeerIssue, receivedQuestion } from '../server/peer-exchange.mjs'
import { attemptReceipts } from './deferredAttachments'
import { uniqueById } from './records'
import type { Issue, Message, Project } from './types'

// A received question only needs the developer after the coordinator
// escalates that exact delivery. Keep this separate from the delivery state.
export function inboxQuestions(p: Project): ReadonlySet<Message> {
  const result = new Set<Message>()
  if (!p.id?.trim() || p.demo || p.activityStale || p.storageHold || !p.issues?.some(openPeerIssue))
    return result
  const issues = new Set(uniqueById(p.issues))
  const escalations = new Map<string, Issue | undefined>()
  for (const i of p.issues) {
    if (!i.message || i.closed || !('peerQuestion' in i) || !i.peerQuestion) continue
    escalations.set(i.message, issues.has(i) && !escalations.has(i.message) ? i : undefined)
  }
  // Even a conflicting reply prevents us from saying it is safe to answer.
  for (const m of p.messages) if (m.replyTo) escalations.delete(m.replyTo)
  if (!escalations.size) return result
  const workers = new Map(
    uniqueById(p.workers)
      .filter((w) => !w.archived)
      .map((w) => [w.id, w]),
  )
  const tasks = new Map(uniqueById(p.tasks).map((t) => [t.id, t]))
  let runs: ReturnType<typeof attemptReceipts> | undefined
  for (const m of uniqueById(p.messages)) {
    const issue = escalations.get(m.id)
    if (!issue || !receivedQuestion(m) || m.replyTo || m.resume || !m.from || !workers.has(m.from)) continue
    const recipient = workers.get(m.to)
    const run = recipient?.run
    const task = m.task ? tasks.get(m.task) : undefined
    if (
      !recipient ||
      run?.delivery === m.id ||
      (m.attempt && run?.key === m.attempt) ||
      !matchesPeerIssue(issue, m, task) ||
      !Number.isFinite(issue.at) ||
      !(issue.at >= (m.receivedAt ?? m.at) && (m.receivedAt ?? m.at) >= m.at) ||
      (task && (!(task.at <= m.at) || !task.title?.trim()))
    )
      continue
    if (task && 'senderAttempt' in m && m.senderAttempt !== undefined) {
      runs ??= attemptReceipts(p)
      const owner = typeof m.senderAttempt === 'string' && runs.confirmed(m.senderAttempt)
      if (!owner || owner.task !== task || owner.attempt.worker !== m.from) continue
    }
    result.add(m)
  }
  return result
}
