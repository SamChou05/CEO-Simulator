import { createHash } from 'node:crypto'
import { addReply } from '../conversation.mjs'
import { saveDraft } from '../runtime-writes.mjs'
import { id } from '../store.mjs'
import { short } from '../turn-context.mjs'
import { check } from '../validation.mjs'
import { readOriginalAnswer, RecoveryHistoryError } from './reconcile-history.mjs'
import {
  checkChat,
  cleanCheckout,
  identifier,
  recoveryScope,
  RecoveryPeerHold,
  RecoveryUnavailable,
  requireRecovery,
} from './reconcile-scope.mjs'

const stale = 'This recovery changed or expired. Check the original result again before continuing.'
const invalid = 'Choose the exact interrupted task and latest attempt.'
const conflict = 'This request key belongs to another action. Review the original result again.'
const digest = (fields) => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
const fields = ['project', 'key', 'worker', 'task', 'attempt', 'turn', 'expectedAssignmentVersion']
const approvals = new WeakMap()
const lifetime = 5 * 60_000

function target(p, a, commit) {
  const keys = commit ? [...fields, 'review'] : fields
  check(
    a.type === (commit ? 'recoverResult' : 'reviewRecovery') &&
      a.project === p.id &&
      Object.keys(a).length === keys.length + 1 &&
      keys.every((k) => Object.hasOwn(a, k) && identifier(a[k])) &&
      /^[0-9a-f]{32}$/.test(a.expectedAssignmentVersion),
    invalid,
  )
  return digest([a.project, a.worker, a.task, a.attempt, a.turn, a.expectedAssignmentVersion])
}

function reason(error) {
  return error instanceof RecoveryUnavailable || error instanceof RecoveryHistoryError
    ? error.message
    : 'Could not verify the original turn. Reconnect and check the checkout before trying again.'
}

function version(p, { hold, attempt, w, cwd, before, connection, thread }) {
  return digest([
    connection,
    thread,
    cwd,
    before,
    w.id,
    w.name,
    hold.id,
    hold.at,
    attempt.id,
    attempt.recovery.revision,
    attempt.startedAt,
    attempt.endedAt,
    // A message can arrive and be resolved in another tab between inspection
    // and submission. Bind this worker's receipt history without storing text.
    p.messages
      .filter((m) => m.from === w.id || m.to === w.id)
      .map((m) => [m.id, m.at, m.attempt, m.state, m.dismissed]),
  ])
}

async function inspect(c, p, a) {
  const scope = recoveryScope(c, p, a)
  const original = version(p, scope)
  const { thread, cwd, prompt, previous } = scope
  const answer = await readOriginalAnswer(c.transport(scope.w), {
    thread,
    cwd,
    attempt: a.attempt,
    turn: a.turn,
    prompt,
    previous,
  })
  requireRecovery(version(p, recoveryScope(c, p, a)) === original, stale)
  const checkout = cleanCheckout(await c.observeCheckout(cwd))
  requireRecovery(
    checkout.branch === scope.before.branch && checkout.revision === scope.before.revision,
    'The checkout changed since the original turn started. Inspect those changes manually.',
  )
  return { original, answer, checkout }
}

// Run synchronously after every asynchronous inspection. Nothing may await
// between this last identity check and issuing the preview or committing it.
function verified(c, p, a, { original, answer }) {
  const scope = recoveryScope(c, p, a)
  requireRecovery(version(p, scope) === original, stale)
  checkChat(scope, answer)
  return scope
}

export async function reviewRecovery(c, p, action) {
  const a = { ...action }
  const request = target(p, a, false)
  try {
    const evidence = await inspect(c, p, a)
    const { thread, attempt } = verified(c, p, a, evidence)
    const {
      checkout,
      answer: { item, reply },
    } = evidence
    const checkedAt = Date.now()
    const expiresAt = checkedAt + lifetime
    const review = id()
    // Keep only bounded, process-local digests. Losing this cache can never
    // authorize an action, and committed receipts survive server restarts.
    if (!approvals.has(c)) approvals.set(c, new Map())
    const cache = approvals.get(c)
    if (cache.size >= 128) cache.delete(cache.keys().next().value)
    cache.set(review, { request, signature: digest(evidence), checkedAt, expiresAt })
    return {
      eligible: true,
      ...(attempt.recovery.revision && { revisionProof: attempt.recovery.revision }),
      review,
      task: a.task,
      worker: a.worker,
      attempt: a.attempt,
      turn: a.turn,
      thread,
      item,
      reply,
      checkedAt,
      expiresAt,
      checkout,
    }
  } catch (error) {
    return {
      eligible: false,
      reason: reason(error),
      ...(error instanceof RecoveryPeerHold && { peerHold: error.peerHold }),
    }
  }
}

function receipt(p, op, hash) {
  const prior = p.calls[op]
  if (prior) {
    check(prior.recoveryRequest === hash, conflict)
    return prior.result
  }
  // Older transports regenerate keys. The opaque approval is itself unique
  // to one inspected result, never to a new inspection or changed target.
  return Object.values(p.calls).find((row) => row.recoveryRequest === hash)?.result
}

function persist(c, p, { t, w, attempt, hold }, { item, reply }, op, hash) {
  const at = Date.now()
  // Always enter the ordinary result review flow, even when this task would
  // normally auto-complete. No scheduling or side effects of finish() here.
  const review = {
    id: id(),
    at,
    kind: 'review',
    worker: w.id,
    task: t.id,
    title: 'Review recovered result · ' + short(t.title),
    reason: ['Recovered from the original Codex turn. Inspect the checkout before accepting.', t.expected]
      .filter(Boolean)
      .join(' '),
    result: reply,
  }
  const event = {
    id: id(),
    at,
    kind: 'issue',
    worker: w.id,
    ref: review.id,
    text: 'Recovered original turn for result review',
  }
  const closed = { ...hold, closed: 'Recovered for review', recoveredReview: review.id }
  // Preserve the interruption time and reason. Today's clean checkout is
  // not an end-of-turn observation and cannot establish a code handoff.
  const completed = { ...attempt, status: 'completed', recoveredAt: at, recoveredItem: item }
  const blocked = {
    ...t,
    status: 'blocked',
    result: reply,
    attempts: [...t.attempts.slice(0, -1), completed],
  }
  const worker = { ...w, chat: w.chat.map((row) => (row.id === item ? { ...row } : row)) }
  addReply(worker, item, reply, { phase: 'final_answer' })
  const saved = { result: review.id, recoveryRequest: hash }
  const draft = {
    ...p,
    workers: p.workers.map((row) => (row === w ? worker : row)),
    tasks: p.tasks.map((row) => (row === t ? blocked : row)),
    issues: [review, ...p.issues.map((row) => (row === hold ? closed : row))],
    events: [event, ...p.events].slice(0, 200),
    calls: { ...p.calls, [op]: saved },
  }
  saveDraft(c, p, draft, [event])
  Object.assign(attempt, completed)
  Object.assign(t, { status: blocked.status, result: reply })
  Object.assign(hold, closed)
  w.chat = worker.chat
  p.issues.unshift(review)
  p.events = draft.events
  p.calls[op] = saved
  c.changed()
  return review.id
}

export async function recoverResult(c, p, action) {
  const a = { ...action }
  const request = target(p, a, true)
  const hash = digest([request, a.review])
  const op = 'action:' + a.key
  const prior = receipt(p, op, hash)
  if (prior) return prior
  const cache = approvals.get(c)
  const approval = cache?.get(a.review)
  const current = () =>
    approval &&
    cache.get(a.review) === approval &&
    approval.request === request &&
    Date.now() >= approval.checkedAt &&
    Date.now() < approval.expiresAt
  check(current(), stale)
  let scope, evidence
  try {
    evidence = await inspect(c, p, a)
    const replay = receipt(p, op, hash)
    if (replay) return replay
    scope = verified(c, p, a, evidence)
    requireRecovery(current() && digest(evidence) === approval.signature, stale)
  } catch (error) {
    // Another tab may have committed this very choice during the read.
    const replay = receipt(p, op, hash)
    if (replay) return replay
    cache.delete(a.review)
    throw new Error(reason(error))
  }
  const result = persist(c, p, scope, evidence.answer, op, hash)
  cache.delete(a.review)
  return result
}
