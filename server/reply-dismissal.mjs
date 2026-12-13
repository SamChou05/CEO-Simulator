import { assignmentVersion, requireAssignmentVersion } from './assignment-version.mjs'
import { recipientKey } from './delegation-target.mjs'
import { requestDigest } from './request-digest.mjs'
import { check } from './validation.mjs'

// Match closeTaskIssues, not nextDelivery. Failed or held answers are also
// retired by a move. Never derive this review from a delivery's eligibility.
export function replyDismissals(p, only) {
  const pending = new Map()
  const questions = new Map()
  if (!p.demo) {
    for (const m of p.messages) {
      if (!m.resume || m.state !== 'sent' || m.dismissed || (only && only !== m.resume)) continue
      if (!pending.has(m.resume)) pending.set(m.resume, [])
      pending.get(m.resume).push(m)
      if (m.replyTo) questions.set(m.replyTo, [])
    }
  }
  if (!pending.size) return () => undefined

  // Only index linked questions and hash each once, even for ambiguous links.
  const tasks = new Map()
  for (const t of p.tasks) {
    if (pending.has(t.id)) tasks.set(t.id, tasks.has(t.id) ? undefined : t)
  }
  const owners = new Map()
  for (const w of p.workers) owners.set(w.id, owners.has(w.id) ? undefined : w)
  const identity = (id) => {
    const w = owners.get(id)
    return w && [recipientKey(p, w), w.accountId, w.codex, w.archived, w.profileRevision]
  }
  function version({ attempts, ...message }) {
    const last = attempts?.at(-1)
    return requestDigest([
      message,
      identity(message.from),
      identity(message.to),
      attempts?.length,
      last?.id,
      last?.worker,
      last?.turn,
      last?.status,
    ])
  }
  for (const m of p.messages) {
    const linked = questions.get(m.id)
    if (linked) linked.push(version(m))
  }
  return (task) => {
    const replies = pending.get(task.id)
    if (!replies) return
    const owner = owners.get(task.worker)
    // Ambiguous identity cannot issue a version or authorize a move.
    if (!owner || tasks.get(task.id) !== task) return null
    if (task.status === 'cancelled' || task.status === 'completed') return
    const active = owner.run?.task === task.id ? owner.run : undefined
    const last = task.attempts?.at(-1)
    return requestDigest([
      'dismiss-replies-v1',
      p.id,
      task.id,
      assignmentVersion(task),
      identity(task.worker),
      task.status,
      active?.key,
      active?.turn,
      task.attempts?.length,
      last?.id,
      last?.status,
      last?.turn,
      replies.map((m) => [version(m), questions.get(m.replyTo)]),
    ])
  }
}

const changed = 'Review the pending replies and confirm their dismissal before moving this assignment.'

// checkReviewedMove verifies expectedOwner against the exact destination ID.
// Same-owner edits preserve replies. A live move rechecks at confirmed interruption.
export function checkReplyDismissal(c, p, action) {
  if (action.type !== 'reassign' && action.type !== 'editTask') return
  const supplied = Object.hasOwn(action, 'expectedReplyDismissal')
  const task = p.tasks.find((t) => t.id === action.id)
  const next = task && action.worker && c.pick(p, action.worker)
  if (!next || next.id === task.worker) {
    check(!supplied, changed)
    return
  }
  const current = replyDismissals(p, task.id)(task)
  if (!supplied && current === undefined) return
  check(
    supplied &&
      current &&
      current === action.expectedReplyDismissal &&
      action.expectedOwner &&
      (action.expectedWorker === undefined || action.expectedWorker === task.worker),
    changed,
  )
  requireAssignmentVersion(task, action)
}
