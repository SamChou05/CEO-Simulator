import { isAbsolute } from 'node:path'
import { withMoveNote } from '../move-note.mjs'
import { assignmentVersion } from '../assignment-version.mjs'
import { requestDigest } from '../request-digest.mjs'
import { decisionWaitReason } from '../decision-gates.mjs'
import { matchesDeferredChoice } from '../deferred-messages.mjs'
import { workerKey } from '../usage/budget.mjs'

export class RecoveryUnavailable extends Error {}
export function requireRecovery(ok, reason) {
  if (!ok) throw new RecoveryUnavailable(reason)
}

const changed = 'The interrupted assignment changed. Refresh it and check the original turn again.'
const busy = 'Wait for active work, terminal sessions and pending requests to finish before checking again.'
const peer = 'Review peer messages or delegated work separately before continuing this task.'
export const identifier = (v) => typeof v === 'string' && /^[a-zA-Z0-9_.:-]{1,256}$/.test(v)

function one(rows, key) {
  const matches = rows.filter((row) => row.id === key)
  requireRecovery(matches.length === 1, changed)
  return matches[0]
}

export function cleanCheckout(state) {
  requireRecovery(
    state?.dirty === false &&
      !state.error &&
      typeof state.branch === 'string' &&
      !!state.branch.trim() &&
      state.branch.length <= 256 &&
      !/[\p{Cc}\p{Cf}]/u.test(state.branch) &&
      typeof state.revision === 'string' &&
      /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(state.revision),
    'Recovery requires a recorded clean checkout and a current clean checkout on the same branch and revision.',
  )
  return { branch: state.branch, revision: state.revision, dirty: false }
}

function noPendingWork(c, p, w, t, attempt, cwd) {
  requireRecovery(
    !Object.values(p.calls).some((row) => row?.steer?.attempt === attempt.id),
    'This turn had a steering request. Review its conversation and delivery separately.',
  )
  requireRecovery(
    !c.checks.busy(cwd) &&
      !c.checks.terminalBusy(cwd) &&
      !c.projects.some((project) =>
        project.workers.some((other) => other.run && (other.cwd || project.cwd) === cwd),
      ) &&
      ![...c.requests.values()].some(
        (r) =>
          r.w === w ||
          r.thread === w.codex ||
          r.turn === attempt.turn ||
          r.run?.key === attempt.id ||
          r.issue?.task === t.id,
      ) &&
      ![...c.pendingTools.values()].some(({ run }) => run?.key === attempt.id || run?.task === t.id) &&
      ![...c.inflight.keys()].some((key) => JSON.parse(key)[0] === p.id),
    busy,
  )
  requireRecovery(
    !t.parent &&
      !t.peer &&
      !t.continuation &&
      !attempt.dismissedQuestion &&
      !attempt.deliveries?.length &&
      !attempt.deferred?.length &&
      !p.tasks.some((row) => row.parent === t.id) &&
      !p.messages.some(
        (m) =>
          m.task === t.id ||
          m.resume === t.id ||
          m.attempt === attempt.id ||
          (!m.dismissed && m.state !== 'acted' && (m.from === w.id || m.to === w.id)),
      ),
    peer,
  )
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
      matchesDeferredChoice(attempt.moveNote, attempt.skippedDeferred) &&
      binding.skippedDeferred === attempt.skippedDeferred &&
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
          (other) =>
            (record !== t || other !== attempt) && (other.id === attempt.id || other.turn === a.turn),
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
  noPendingWork(c, p, w, t, attempt, cwd)
  const before = cleanCheckout(attempt.before)
  return { t, w, attempt, hold, cwd, before, thread: binding.thread, connection: c.connectionFor(w) }
}

// Sync can already have inserted the final reply. Only its exact provider ID
// may be reused, and a conflicting completed reply must never be overwritten.
export function checkChat({ w, t, attempt }, { item, reply }) {
  const input = one(w.chat, attempt.id)
  const matches = w.chat.filter((row) => row.id === item)
  const [row] = matches
  requireRecovery(
    input.role === 'user' &&
      input.text === withMoveNote(t.title, attempt.moveNote) &&
      (!matches.length ||
        (matches.length === 1 &&
          row.role === 'agent' &&
          !row.planningReply &&
          (row.completedReply ? row.text === reply : w.chat.at(-1) === row && reply.startsWith(row.text)))),
    'The conversation no longer matches this turn. Refresh the thread and check the result again.',
  )
}
