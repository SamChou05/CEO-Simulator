import { assignmentVersion } from './assignment-version.mjs'
import { peerExchange } from './peer-exchange.mjs'
import { requestDigest } from './request-digest.mjs'

// The specialist can already be working on something else. Neither endpoint's
// current turn, queue, private instructions or chat defines this exchange.
function endpoint(w) {
  return [w.id, w.name, w.role, w.lead, w.profileRevision, w.provider, w.accountId, w.codex, w.cwd, w.branch]
}

export function peerAnswer(p, messageId) {
  const exchange = peerExchange(p, messageId)
  if (!exchange?.issue) return exchange
  const { question: q, asker, specialist, task, issue } = exchange
  const version = requestDigest([
    'peer-answer-v1',
    p.id,
    p.cwd,
    p.branch,
    issue.id,
    issue.at,
    issue.title,
    issue.reason,
    issue.recommendation,
    issue.method,
    q.id,
    q.at,
    q.text,
    q.files,
    q.remaining,
    q.createdByUser,
    q.receivedAt,
    q.attempt,
    q.senderAttempt,
    endpoint(asker),
    endpoint(specialist),
    task?.id,
    task?.at,
    task?.status,
    task?.attempts?.at(-1)?.id,
    task && assignmentVersion(task),
  ])
  return { question: q, issue, version }
}

// Bind the answer to the question, assignment and recipient displayed in
// the Inbox. Ignore live output, progress, queue moves and unrelated work.
export function answerVersion(p, i) {
  if (!i || i.kind !== 'question' || i.closed) return
  if (i.peerQuestion) {
    const reviewed = peerAnswer(p, i.message)
    return reviewed?.issue === i ? reviewed.version : undefined
  }
  const w = p.workers.find((row) => row.id === i.worker)
  const t = i.task && p.tasks.find((row) => row.id === i.task)
  return requestDigest([
    p.id,
    p.cwd,
    p.branch,
    i.id,
    i.at,
    i.title,
    i.reason,
    i.recommendation,
    i.method,
    i.request,
    i.op,
    i.message,
    i.worker,
    w?.name,
    w?.role,
    w?.lead,
    w?.archived,
    w?.codex,
    w?.cwd,
    w?.branch,
    w?.profileRevision,
    w?.run?.key,
    w?.run?.turn,
    i.task,
    t?.status,
    t?.attempts?.at(-1)?.id,
    t && assignmentVersion(t),
  ])
}
