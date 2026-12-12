import { prerequisiteReview } from './codeWait.mjs'
import type { Issue, Panel, Project, Task } from '../types'
import { deliveryLabel, pendingAssignment, priorReceipt } from '../messageDelivery'
import { delegatedWait } from './delegatedWait.mjs'
import { gateAction, type workGate } from './workGate.mjs'

type Gate = ReturnType<typeof workGate>
type Wait = { text: string; compact?: string; target: Panel }

const join = (...pieces: (string | undefined | false)[]) => pieces.filter(Boolean).join(' · ')

// An agent can have another assignment on hold. Keep that request reachable
// without presenting it as the reason the displayed assignment is waiting.
export function otherHold(p: Project, t: Task | undefined, issue: Issue | undefined, gate: Gate) {
  if (!t || !issue || (gate?.direct && issue.id === gate.issue.id)) return
  if (issue.task && issue.task !== t.id) {
    const other = p.tasks.find((x) => x.id === issue.task)
    return { label: 'Other task', detail: join('Other task', other?.title) }
  }
  if (!issue.task && (issue.message || issue.deliveries?.length))
    return { label: 'Message', detail: 'Message' }
}

// Identify the immediate owners before describing a potentially deeper
// decision. Keep the decision itself as the quickest way to unblock the work.
export function workerWait(p: Project, t: Task | undefined, gate: Gate): Wait | undefined {
  if (!t) return
  if (t.status === 'queued') {
    const shared = delegatedWait(p, t)
    if (shared && !gate?.direct) return { text: shared.text, target: shared.panel }
  }
  if (t.status !== 'waiting') return
  const name = (id: string) => p.workers.find((w) => w.id === id)?.name || 'Unavailable agent'
  const pending: Task[] = []
  let repair: string | undefined
  for (const id of t.deps) {
    const dep = p.tasks.find((x) => x.id === id)
    if (dep?.status === 'completed' || (dep?.status === 'cancelled' && dep.parent === t.id)) continue
    if (!dep || dep.status === 'cancelled') {
      repair ??= dep ? 'Prerequisite cancelled · ' + dep.title : 'Prerequisite missing'
    } else pending.push(dep)
  }
  const questions = p.messages.filter(
    (m) =>
      m.from === t.worker && m.task === t.id && m.kind === 'question' && m.state !== 'acted' && !m.dismissed,
  )
  const owners = [...new Set([...pending.map((dep) => dep.worker), ...questions.map((q) => q.to)])]
  const names = owners.map(name).join(' + ')
  const waiting = names && 'Waiting for ' + names
  if (gate) {
    const { label, hint, panel } = gateAction(p, gate)
    // Budget alerts may name a different representative. Use the owner
    // of the actual prerequisite, never that representative.
    const cause = !gate.direct && p.tasks.find((x) => x.id === gate.task)
    const review =
      cause && (owners.length !== 1 || owners[0] !== cause.worker)
        ? label + ' for ' + name(cause.worker)
        : label
    return {
      text: gate.direct ? join(waiting, label, hint) : join(waiting, hint, review, gate.issue.title),
      compact: join(names, gate.direct ? hint : review),
      target: panel,
    }
  }
  if (repair)
    return { text: join(repair, 'Edit prerequisites'), target: { kind: 'task', id: t.id, tab: 'edit' } }
  const review = prerequisiteReview(p, t)
  if (review?.panel) return { text: join(review.hint, review.action), target: review.panel }
  if (!pending.length && t.waitReason) {
    if (t.moveCommit && t.checkRuns?.at(-1)?.status === 'running')
      return { text: 'Project check running', target: { kind: 'task', id: t.id, tab: 'checks' } }
    return {
      text: review?.label ? join(review.label, review.action, t.waitReason) : t.waitReason,
      compact: review?.label && join('Needs code', review.label),
      target: { kind: 'task', id: t.id },
    }
  }
  const question = questions[0]
  if (!pending.length && !question) return
  const receipt =
    question &&
    (question.failed
      ? 'Delivery failed'
      : priorReceipt(question) || pendingAssignment(question)
        ? deliveryLabel(question)
        : question.state === 'sent'
          ? 'Awaiting delivery'
          : 'Reply pending')
  const detail = join(...pending.map((x) => x.title), receipt, ...questions.map((m) => m.text))
  return {
    text: join(waiting, detail),
    compact: join(names, detail),
    target: pending.length ? { kind: 'task', id: pending[0].id } : { kind: 'message', id: question.id },
  }
}
