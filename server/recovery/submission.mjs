import { attemptAccount } from '../accounts/routing.mjs'
import { ownedAttempt, timestamp } from '../attempt-evidence.mjs'
import { validGuidanceReceipt } from '../result-brief.mjs'
import { identifier } from './identity.mjs'
import { peerHold } from './peer-hold.mjs'

const text = ['completed', 'remaining', 'caution']
const fields = new Set(['attempt', 'worker', 'atMove', 'previewMatched', ...text])

function plainNote(note) {
  if (
    !note ||
    !validGuidanceReceipt(note.atMove) ||
    (note.previewMatched !== undefined && note.previewMatched !== true) ||
    !Object.keys(note).every((key) => fields.has(key))
  )
    return false
  const values = text.filter((key) => Object.hasOwn(note, key)).map((key) => note[key])
  return (
    values.length > 0 &&
    values.every(
      (value) =>
        typeof value === 'string' &&
        value.length > 0 &&
        value.length <= 2000 &&
        value.trim() === value &&
        value.isWellFormed() &&
        !value.includes('\0'),
    )
  )
}

function ordinaryAttempt(p, t, w, a) {
  return (
    !w.imported &&
    !w.archived &&
    !w.run &&
    [w.provider, a.provider].every((v) => v === undefined || v === 'codex') &&
    attemptAccount(a, w) &&
    !a.planning &&
    !a.concurrent &&
    !a.moveCommit &&
    !a.checkRunId &&
    !a.resultFilter &&
    !a.resultBrief &&
    !a.skippedDeferred &&
    !peerHold(p, t, a)
  )
}

function requested(p, t, w, a) {
  return p.issues.some(
    (i) =>
      (i.task === t.id || (i.worker === w.id && i.at >= a.startedAt)) &&
      (i.stop || i.request != null || ['stop', 'permission', 'input'].includes(i.kind)),
  )
}

function matchesIssue(p, t, w, attempt, hold) {
  return (
    identifier(hold?.id) &&
    hold.kind === attempt.status &&
    hold.worker === w.id &&
    hold.task === t.id &&
    hold.at >= attempt.endedAt &&
    !hold.stop &&
    (!hold.turn || hold.turn === attempt.turn) &&
    !hold.message &&
    !hold.deliveries &&
    !hold.peerQuestion &&
    !hold.recoveredReview &&
    !p.issues.some((i) => i !== hold && i.id === hold.id) &&
    !requested(p, t, w, attempt)
  )
}

// A confirmed manual interrupt closes the run without raising an issue.
// Between the original start and this reservation require exactly the
// source's stop and move records, never infer an action from its label.
function interruptedLineage(p, t, prior, a) {
  if (prior.status !== 'interrupted' || prior.reason || !Array.isArray(p.events)) return
  const rows = p.events.filter((e) => e?.kind === 'task' && e.ref === t.id)
  if (
    rows[2]?.startedAttempt !== prior.id ||
    p.events.filter((e) => e?.startedAttempt === prior.id).length !== 1
  )
    return
  const chain = rows.slice(0, 3)
  const [move, stop, start] = chain
  if (
    move.startedAttempt !== undefined ||
    stop.startedAttempt !== undefined ||
    !(
      prior.startedAt <= start.at &&
      start.at <= prior.endedAt &&
      prior.endedAt <= stop.at &&
      stop.at <= move.at &&
      move.at <= a.startedAt
    ) ||
    chain.some(
      (e) =>
        e.worker !== prior.worker ||
        !timestamp(e.at) ||
        !identifier(e.id) ||
        p.events.filter((other) => other?.id === e.id).length !== 1,
    )
  )
    return
  return chain.map((e) => [e.id, e.at])
}

// The first receiving reservation must immediately follow the reviewed
// failure. A failed bind, retry or an older note cannot supply the source.
export function plainMoveSource(p, t, w, a) {
  const note = a.moveNote
  if (
    !plainNote(note) ||
    note.worker !== w.id ||
    !Array.isArray(t.attempts) ||
    t.attempts.length !== 2 ||
    t.attempts[1] !== a ||
    t.evidence ||
    t.handoff ||
    t.requireCheck ||
    t.checkAfterDelegation ||
    t.delegation ||
    t.allowOverlap ||
    t.warned ||
    t.deps?.length ||
    t.decisionRefs?.length ||
    t.mission ||
    t.resultFilter ||
    t.resultBrief ||
    t.attempts.some(
      (run) =>
        run?.skippedDeferred !== undefined ||
        run?.unconfirmed?.length ||
        run?.verified?.length ||
        run?.delegatedReports ||
        run?.inputReports,
    )
  )
    return
  const [prior] = t.attempts
  if (
    !prior?.recovery ||
    prior.id !== note.attempt ||
    prior.worker === w.id ||
    ![prior.worker, prior.id, prior.turn].every(identifier) ||
    !['failed', 'interrupted'].includes(prior.status) ||
    ![prior.startedAt, prior.endedAt, a.startedAt].every(timestamp) ||
    prior.startedAt > prior.endedAt ||
    prior.endedAt > a.startedAt ||
    prior.moveNote ||
    Object.keys(prior.recovery).length !== 3 ||
    prior.recovery.task !== t.id ||
    p.messages.some((m) => m.senderAttempt === prior.id || m.senderAttempt === a.id)
  )
    return
  const match = ownedAttempt(p, { task: t.id, worker: prior.worker, attempt: prior.id, turn: prior.turn })
  const from = match?.worker
  if (
    !from ||
    match.attempt !== prior ||
    !ordinaryAttempt(p, t, from, prior) ||
    !identifier(from.codex) ||
    from.codex === w.codex ||
    prior.recovery.thread !== from.codex ||
    prior.cwd !== (from.cwd || p.cwd)
  )
    return
  const [issue, extra] = p.issues.filter((i) => i.task === t.id && i.closed)
  if (extra) return
  if (issue) {
    if (
      typeof issue.closed !== 'string' ||
      !matchesIssue(p, t, from, prior, issue) ||
      !timestamp(issue.at) ||
      issue.at > a.startedAt
    )
      return
    return { worker: from, attempt: prior, lineage: [issue.id, issue.at] }
  }
  const lineage = interruptedLineage(p, t, prior, a)
  if (lineage && !requested(p, t, from, prior)) return { worker: from, attempt: prior, lineage }
}

// The browser and the coordinator must agree on what can be inspected.
// The server separately verifies the dispatch reservation, live connection,
// assignment digest and usage ledger before and after each history read.
export function submissionScope(p, t, w, attempt, version) {
  const binding = attempt.recovery
  if (
    !binding ||
    attempt.turn !== undefined ||
    binding.task !== t.id ||
    binding.thread !== w.codex ||
    !identifier(version) ||
    binding.version !== version ||
    Object.keys(binding).length !== (attempt.moveNote === undefined ? 3 : 4) ||
    ![p.id, w.id, w.codex, t.id, attempt.id].every(identifier) ||
    t.worker !== w.id ||
    attempt.status !== t.status ||
    !['interrupted', 'failed'].includes(t.status) ||
    !ordinaryAttempt(p, t, w, attempt)
  )
    return
  const ordinary =
    !t.result &&
    !t.planOnly &&
    !t.proposal &&
    !t.handoff &&
    !['handoff', 'reply'].includes(t.evidence?.kind) &&
    !t.requireCheck &&
    !t.codeDeps?.length &&
    !t.moveCommit &&
    !t.moveNote &&
    !t.checkAfterDelegation
  if (!ordinary) return
  const [hold, extra] = p.issues.filter((i) => !i.closed && (i.task === t.id || i.worker === t.worker))
  if (extra || !matchesIssue(p, t, w, attempt, hold)) return
  if (attempt.moveNote === undefined) return { hold }
  if (typeof binding.moveSubmission !== 'string' || !/^[a-f0-9]{64}$/.test(binding.moveSubmission)) return
  const source = plainMoveSource(p, t, w, attempt)
  if (source) return { hold, source }
}
