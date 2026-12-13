import { passingCheck, setCheckRequirement } from './checks/requirements.mjs'
import { decisionWaitReason } from './decision-gates.mjs'
import { hasBriefGuard, moveBriefWaitReason } from './move-brief-gate.mjs'
import { briefReceipt } from './project-brief.mjs'
import { owner } from './worker-location.mjs'

export { owner }

// Task graph rules operate on project state alone. The coordinator persists
// changes and decides when a ready assignment can start.
export function task(p, key) {
  const assignment = p.tasks.find((t) => t.id === key)
  if (!assignment) throw new Error('Task not found')
  return assignment
}

export const openIssue = (p, key) => p.issues.find((i) => i.worker === key && !i.closed)
export const terminal = (t) => ['completed', 'cancelled'].includes(t.status)
export const waiting = (p, key) =>
  p.messages.filter((m) => m.from === key && m.kind === 'question' && m.state !== 'acted' && !m.dismissed)

// A lead reports cancellation of its own delegated work. The child remains
// unavailable as a prerequisite for any other assignment.
const cancelledChild = (child, lead) => child.status === 'cancelled' && child.parent === lead.id

export function validateDeps(p, deps, self) {
  if (!Array.isArray(deps)) throw new Error('Dependencies must be a list of tasks')
  const seen = new Set()
  function inspect(key, dependent) {
    if (key === self) throw new Error('This would create a circular dependency')
    if (seen.has(key)) return
    const t = task(p, key)
    if (p.workers?.some((w) => w.id === t.worker && w.provider === 'claude'))
      throw new Error('A Claude Code text trial cannot be a prerequisite.')
    if (dependent && cancelledChild(t, dependent)) return
    if (t.status === 'cancelled') throw new Error('Choose a prerequisite that has not been cancelled')
    seen.add(key)
    t.deps.forEach((dep) => inspect(dep, t))
    // A lead waits for its children once it finishes planning. Count this
    // implicit dependency even before it has entered the waiting state.
    p.tasks.filter((child) => child.parent === t.id && !terminal(child)).forEach((child) => inspect(child.id))
  }
  deps.forEach((key) => inspect(key))
  return [...new Set(deps)]
}

// Once waitForChildren links a review to its delegated work, an edit cannot
// remove that link. Otherwise the lead starts early and requests a second
// review when it discovers the missing child. Keep cancelled reports too.
export function revisedDeps(p, t, requested = t.deps) {
  if (!Array.isArray(requested)) throw new Error('Dependencies must be a list of tasks')
  const deps = new Set(requested)
  const reports = new Set()
  for (const key of t.deps) {
    const child = p.tasks.find((x) => x.id === key && x.parent === t.id)
    if (!child) continue
    deps.add(key)
    if (cancelledChild(child, t)) reports.add(key)
  }
  validateDeps(
    p,
    [...deps].filter((key) => !reports.has(key)),
    t.id,
  )
  return [...deps]
}

// waitForChildren makes each child a mandatory report dependency. These links
// survive edits, interruptions and restarts, even if a retry replaces the prompt.
// Ordinary prerequisites and a different task on the same lead do not qualify.
export function isChildReview(p, t) {
  return !!t?.deps?.length && p.tasks.some((child) => child.parent === t.id && t.deps.includes(child.id))
}

const unlinkedChildren = (p, t) => p.tasks.filter((x) => x.parent === t.id && !t.deps.includes(x.id))

// Each genuinely new batch needs fresh approval, including manual work
// added during review. Replaying the same link must preserve the generation.
function linkReports(p, t, children) {
  if (t.checkAfterDelegation) setCheckRequirement(p, t, true)
  t.deps = [...t.deps, ...children.map((x) => x.id)]
  t.continuation = 'Review delegated results and finish. Do not re-delegate.'
  return t.checkAfterDelegation
}

// A transfer can retire a pending question or its undelivered answer.
// Preserve review only for a confirmed successful asking attempt. A
// failed asking turn must retain its ordinary recovery authority.
export function retainPeerReports(p, t) {
  if (!t.checkAfterDelegation || !t.peer) return
  const children = unlinkedChildren(p, t)
  if (!children.length) return
  const replies = new Set(
    p.messages
      .filter((m) => m.resume === t.id && m.to === t.worker && m.state === 'sent' && !m.dismissed)
      .map((m) => m.replyTo),
  )
  const asked = p.messages.some(
    (q) =>
      q.kind === 'question' &&
      q.task === t.id &&
      q.from === t.worker &&
      !q.dismissed &&
      (q.state !== 'acted' || replies.has(q.id)) &&
      q.senderAttempt &&
      t.attempts?.some((a) => a.worker === t.worker && a.id === q.senderAttempt && a.status === 'completed'),
  )
  if (asked) linkReports(p, t, children)
}

export function waitForChildren(p, t) {
  const children = unlinkedChildren(p, t)
  if (!children.length) return false
  linkReports(p, t, children)
  t.status = 'waiting'
  return true
}

// A successful lead turn can end waiting on a question before it links
// its children. When all reports are ready the answer can resume review.
export function includeReadyReports(p, t, answer) {
  if (!t?.peer || answer?.resume !== t.id || answer.to !== t.worker) return
  const children = unlinkedChildren(p, t)
  if (!children.length || !children.every(terminal)) return

  // A failed bind or interrupted reservation can be newer than the
  // successful turn that asked. Only that exact question can establish
  // review authority across retries. A failed asking turn stays resumable.
  if (t.attempts?.at(-1)?.status !== 'completed') {
    const question = p.messages.find(
      (m) =>
        m.id === answer.replyTo &&
        m.kind === 'question' &&
        m.task === t.id &&
        m.from === t.worker &&
        m.to === answer.from &&
        m.state === 'acted',
    )
    const attempt = question?.senderAttempt
    if (
      !attempt ||
      !t.attempts?.some((a) => a.id === attempt && a.worker === t.worker && a.status === 'completed')
    )
      return
  }
  return linkReports(p, t, children)
}

export function schedule(p, tasks = p.tasks) {
  let guidance
  for (const t of tasks) {
    if (['queued', 'waiting'].includes(t.status)) {
      const run = (t.codeDeps?.length || t.moveCommit || t.requireCheck) && owner(p, t.worker).run
      const checking = run?.checking && run.task === t.id
      const waitingOnPeer = t.peer && waiting(p, t.worker).some((m) => m.task === t.id)
      const satisfied = t.deps.every((k) => {
        const dep = task(p, k)
        return dep.status === 'completed' || cancelledChild(dep, t)
      })
      t.status =
        !waitingOnPeer &&
        satisfied &&
        !checking &&
        !t.waitReason &&
        (!t.requireCheck || passingCheck(p, t)) &&
        !(t.decisionRefs?.length && decisionWaitReason(p, t)) &&
        !(hasBriefGuard(t) && moveBriefWaitReason(p, t, (guidance ??= briefReceipt(p))))
          ? 'queued'
          : 'waiting'
    } else delete t.waitReason
  }
}
