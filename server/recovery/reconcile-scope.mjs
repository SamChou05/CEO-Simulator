import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { assignmentInput, revisionFeedback } from '../revision-input.mjs'
import { revisionBinding } from './revision.mjs'
import { withMoveNote } from '../move-note.mjs'
import { assignmentVersion } from '../assignment-version.mjs'
import { requestDigest } from '../request-digest.mjs'
import { decisionWaitReason } from '../decision-gates.mjs'
import { validResultBrief } from '../result-brief.mjs'
import { validResultFilter } from '../result-filter.mjs'
import { matchesDeferredChoice } from '../deferred-messages.mjs'
import { accountId, belongsTo } from '../accounts/routing.mjs'
import { reservationCheckout } from '../worker-location.mjs'
import { workerKey } from '../usage/budget.mjs'
import { identifier, isCleanCheckout } from './identity.mjs'
import { peerHold } from './peer-hold.mjs'

export { identifier }

export class RecoveryUnavailable extends Error {}
export class RecoveryPeerHold extends RecoveryUnavailable {
  constructor(hold) {
    super('Review peer messages or delegated work separately before continuing this task.')
    this.peerHold = hold
  }
}
export function requireRecovery(ok, reason) {
  if (!ok) throw new RecoveryUnavailable(reason)
}

const changed = 'The interrupted assignment changed. Refresh it and check the original turn again.'
const busy = 'Wait for active work, terminal sessions and pending requests to finish before checking again.'

function one(rows, key) {
  const matches = rows.filter((row) => row.id === key)
  requireRecovery(matches.length === 1, changed)
  return matches[0]
}

export function cleanCheckout(state) {
  requireRecovery(
    isCleanCheckout(state),
    'Recovery requires a recorded clean checkout and a current clean checkout on the same branch and revision.',
  )
  return { branch: state.branch, revision: state.revision, dirty: false }
}

// Native turn IDs are local to an account. Ignore a collision only when
// the other worker and its routed thread agree on a different account.
function otherAccount(c, w, owner, thread) {
  return (
    !!owner &&
    identifier(owner.id) &&
    identifier(thread) &&
    owner.codex === thread &&
    accountId(owner) !== accountId(w) &&
    belongsTo(c.client, thread, accountId(owner))
  )
}

function conflicts(c, p, w, attempt, other) {
  // Relay attempt IDs must remain unique across accounts.
  if (other.id === attempt.id) return true
  if (other.turn !== attempt.turn) return false
  const [owner, duplicate] = p.workers.filter((row) => row.id === other.worker)
  return (
    !identifier(other.id) ||
    !owner ||
    !!duplicate ||
    accountId(other) !== accountId(owner) ||
    (other.recovery?.thread !== undefined && other.recovery.thread !== owner.codex) ||
    !otherAccount(c, w, owner, owner.codex)
  )
}

function requestOnOtherAccount(c, w, request) {
  const { w: owner, run, thread, turn, issue } = request
  return (
    owner?.run === run &&
    run?.turn === turn &&
    identifier(run.key) &&
    issue?.worker === owner.id &&
    otherAccount(c, w, owner, thread)
  )
}

function noPendingWork(c, p, w, t, attempt, cwd, revision) {
  requireRecovery(
    !Object.values(p.calls).some((row) => row?.steer?.attempt === attempt.id),
    'This turn had a steering request. Review its conversation and delivery separately.',
  )
  requireRecovery(
    !c.checks.busy(cwd) &&
      !c.checks.terminalBusy(cwd) &&
      !c.projects.some((project) =>
        project.workers.some((other) => other.run && reservationCheckout(project, other) === cwd),
      ) &&
      ![...c.requests.values()].some(
        (r) =>
          r.w === w ||
          r.thread === w.codex ||
          (r.turn === attempt.turn && !requestOnOtherAccount(c, w, r)) ||
          r.run?.key === attempt.id ||
          r.issue?.task === t.id,
      ) &&
      ![...c.pendingTools.values()].some(({ run }) => run?.key === attempt.id || run?.task === t.id) &&
      ![...c.inflight.keys()].some((key) => JSON.parse(key)[0] === p.id),
    busy,
  )
  const hold = peerHold(p, t, attempt, !!revision)
  if (hold) throw new RecoveryPeerHold(hold)
}

// Resolve every provider identifier from the original charge and dispatch.
// No historical run, checkout or current assignment is inferred from text.
export function recoveryScope(c, p, a) {
  requireRecovery(!p.demo && c.projects.includes(p) && one(c.projects, a.project) === p, changed)
  requireRecovery(!c.runtimeWrites.hold(p), 'Save pending workspace activity before checking this result.')
  const t = one(p.tasks, a.task)
  const w = one(p.workers, a.worker)
  requireRecovery(c.connected(w), 'Reconnect and sign in to Codex before checking the original result.')
  const attempt = one(t.attempts || [], a.attempt)
  const binding = attempt.recovery
  const cwd = w.cwd || p.cwd
  requireRecovery(
    t.worker === w.id &&
      attempt.worker === w.id &&
      accountId(attempt) === accountId(w) &&
      !w.archived &&
      !c.archiving.has(w) &&
      !w.run &&
      t.status === 'interrupted' &&
      attempt.status === 'interrupted' &&
      attempt === t.attempts.at(-1) &&
      attempt.turn === a.turn &&
      !t.result,
    changed,
  )
  requireRecovery(
    !w.imported &&
      !t.planOnly &&
      !t.proposal &&
      !attempt.planning &&
      !t.requireCheck &&
      !t.codeDeps?.length &&
      !t.moveCommit &&
      !attempt.moveCommit &&
      !attempt.checkRunId &&
      !attempt.verified?.length &&
      !attempt.after?.revision &&
      !attempt.concurrent,
    'Recovery supports ordinary interrupted assignments without planning, imported threads, concurrent edits or code checks.',
  )
  requireRecovery(
    binding &&
      identifier(binding.thread) &&
      binding.thread === w.codex &&
      binding.task === t.id &&
      attempt.cwd === cwd &&
      isAbsolute(cwd),
    'This attempt lacks an exact original thread and task binding. Check the turn and review the checkout manually.',
  )
  requireRecovery(
    binding.version === a.expectedAssignmentVersion &&
      t.resultBrief === undefined &&
      (attempt.resultBrief === undefined
        ? binding.resultBrief === undefined
        : attempt.moveNote === undefined &&
          validResultBrief(t, attempt.resultBrief) &&
          attempt.resultBrief.worker === attempt.worker &&
          isDeepStrictEqual(
            attempt.resultBrief.confirmedBrief ?? attempt.resultBrief.atReview,
            attempt.brief,
          ) &&
          binding.resultBrief === requestDigest(attempt.resultBrief)) &&
      t.resultFilter === undefined &&
      (attempt.resultFilter === undefined
        ? binding.resultFilter === undefined
        : attempt.moveNote === undefined &&
          validResultFilter(t, attempt.resultFilter) &&
          attempt.resultFilter.worker === attempt.worker &&
          binding.resultFilter === requestDigest(attempt.resultFilter)) &&
      matchesDeferredChoice(attempt.resultFilter ?? attempt.moveNote, attempt.skippedDeferred) &&
      binding.skippedDeferred === attempt.skippedDeferred &&
      binding.onlyDeferred ===
        (attempt.moveNote?.onlyDeferred ? requestDigest(attempt.moveNote.onlyDeferred) : undefined) &&
      binding.omissions ===
        (attempt.moveNote?.omitResults ? requestDigest(attempt.moveNote.omitResults) : undefined) &&
      assignmentVersion(t) === binding.version &&
      !decisionWaitReason(p, t) &&
      t.deps.every((key) => one(p.tasks, key).status === 'completed'),
    changed,
  )
  const usage = p.usage?.workers[workerKey(w)]
  requireRecovery(
    usage?.key === attempt.id &&
      usage.lastTurn === a.turn &&
      usage.startedAt == null &&
      c.projects.flatMap((project) => project.workers).filter((owner) => owner.codex === w.codex).length ===
        1 &&
      ![...p.tasks, ...p.messages].some((record) =>
        record.attempts?.some(
          (other) => (record !== t || other !== attempt) && conflicts(c, p, w, attempt, other),
        ),
      ),
    'The original turn is no longer uniquely bound to this agent and attempt.',
  )
  const open = p.issues.filter((i) => !i.closed && (i.task === t.id || i.worker === w.id))
  const [hold] = open
  requireRecovery(
    open.length === 1 &&
      hold.kind === 'interrupted' &&
      hold.worker === w.id &&
      hold.task === t.id &&
      identifier(hold.id) &&
      one(p.issues, hold.id) === hold &&
      !hold.recoveredReview &&
      !hold.stop &&
      !hold.message &&
      !hold.deliveries &&
      !hold.peerQuestion &&
      hold.at >= attempt.endedAt &&
      !p.issues.some(
        (i) =>
          (i.task === t.id || (i.worker === w.id && i.at >= attempt.startedAt)) &&
          (i.request != null || i.kind === 'stop' || i.kind === 'permission' || i.kind === 'input'),
      ),
    'Only a single interruption without an outstanding or expired request or stop can be recovered.',
  )
  const revision = binding.revision
  const proof = revision && revisionBinding(p, t, attempt)
  if (revision !== undefined || revisionFeedback(t))
    requireRecovery(
      revision && proof?.digest === revision,
      'Could not verify the original review and unchanged checkout for this revision. Inspect the conversation and checkout manually.',
    )
  noPendingWork(c, p, w, t, attempt, cwd, revision)
  const before = cleanCheckout(attempt.before)
  // Re-create the pre-dispatch input. Including this interruption would
  // incorrectly prepend Resume instructions to the historical revision.
  const input = revision && assignmentInput({ ...t, attempts: t.attempts.slice(0, -1) })
  const prompt = input ? input.text : withMoveNote(t.title, attempt.moveNote)
  return {
    t,
    w,
    attempt,
    hold,
    cwd,
    before,
    prompt,
    chat: input ? input.chat : prompt,
    previous: proof?.previous,
    thread: binding.thread,
    connection: c.connectionFor(w),
  }
}

// Sync can already have inserted the final reply. Only its exact provider ID
// may be reused, and a conflicting completed reply must never be overwritten.
export function checkChat({ w, t, chat, attempt, previous }, { item, reply }) {
  const input = one(w.chat, attempt.id)
  const matches = w.chat.filter((row) => row.id === item)
  const [row] = matches
  if (previous) {
    const original = one(w.chat, t.attempts[0].id)
    const from = w.chat.indexOf(original)
    const at = w.chat.indexOf(input)
    requireRecovery(
      original.role === 'user' &&
        original.text === t.title &&
        from < at &&
        !w.chat.slice(from + 1).some((r) => r !== input && (r.role === 'user' || r.role === 'peer')) &&
        (!row || w.chat.indexOf(row) > at) &&
        !w.chat.slice(at + 1).some((r) => r !== row && r.completedReply),
      changed,
    )
  }
  requireRecovery(
    input.role === 'user' &&
      input.text === chat &&
      (!matches.length ||
        (matches.length === 1 &&
          row.role === 'agent' &&
          !row.planningReply &&
          (row.completedReply ? row.text === reply : w.chat.at(-1) === row && reply.startsWith(row.text)))),
    'The conversation no longer matches this turn. Refresh the thread and check the result again.',
  )
}
