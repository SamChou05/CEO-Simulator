import { attemptAccount } from '../accounts/routing.mjs'
import { identifier } from './identity.mjs'
import { peerHold } from './peer-hold.mjs'

// The browser and the coordinator must agree on what can be inspected.
// The server separately verifies the dispatch reservation, live connection,
// assignment digest and usage ledger before and after each history read.
export function submissionHold(p, t, w, attempt, version) {
  const binding = attempt.recovery
  if (
    !binding ||
    attempt.turn !== undefined ||
    binding.task !== t.id ||
    binding.thread !== w.codex ||
    !identifier(version) ||
    binding.version !== version ||
    Object.keys(binding).length !== 3 ||
    ![p.id, w.id, w.codex, t.id, attempt.id].every(identifier) ||
    w.imported ||
    w.archived ||
    w.run ||
    t.worker !== w.id ||
    attempt.status !== t.status ||
    !['interrupted', 'failed'].includes(t.status) ||
    ![w.provider, attempt.provider].every((v) => v === undefined || v === 'codex') ||
    !attemptAccount(attempt, w)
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
    !t.checkAfterDelegation &&
    !attempt.planning &&
    !attempt.concurrent &&
    !attempt.moveNote &&
    !attempt.moveCommit &&
    !attempt.checkRunId &&
    !attempt.resultFilter &&
    !attempt.resultBrief &&
    !attempt.skippedDeferred &&
    !peerHold(p, t, attempt)
  if (!ordinary) return
  const issues = p.issues.filter((i) => !i.closed && (i.task === t.id || i.worker === t.worker))
  const [hold] = issues
  if (
    issues.length === 1 &&
    identifier(hold.id) &&
    hold.kind === t.status &&
    hold.worker === t.worker &&
    hold.task === t.id &&
    hold.at >= attempt.endedAt &&
    !hold.stop &&
    !hold.turn &&
    !hold.message &&
    !hold.deliveries &&
    !hold.peerQuestion &&
    !hold.recoveredReview &&
    !p.issues.some(
      (i) =>
        (i !== hold && i.id === hold.id) ||
        ((i.task === t.id || (i.worker === t.worker && i.at >= attempt.startedAt)) &&
          (i.stop || i.request != null || ['stop', 'permission', 'input'].includes(i.kind))),
    )
  )
    return hold
}
