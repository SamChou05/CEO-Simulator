import { git } from '../git.mjs'
import { assignmentVersion } from '../assignment-version.mjs'
import { revisionReceipt } from '../attempt-evidence.mjs'
import { requestDigest } from '../request-digest.mjs'
import { passingRun } from './requirements.mjs'
import { checkedCodeChange } from '../providers/claude/code-proof.mjs'

const unavailable = 'Reopen the review for a completed attempt with a clean final commit.'

// Reuse the same ownership and result checks as Send back. A recovered reply
// has no recorded final checkout. Never substitute the current HEAD for it.
export function finalTarget(p, t, { finalReview, finalAttempt }) {
  const issue = p.issues.find((row) => row.id === finalReview)
  if (
    !t ||
    t.planOnly ||
    t.proposal ||
    !issue ||
    issue.kind !== 'review' ||
    issue.closed ||
    issue.acceptance ||
    issue.proposalId ||
    p.issues.some((source) => source.recoveredReview === issue.id) ||
    !finalAttempt ||
    (t.claudePatch ? t.attempts?.at(-1)?.id : revisionReceipt(p, t, issue).attempt) !== finalAttempt
  )
    throw new Error(unavailable)
  const attempt = t.attempts.at(-1)
  if (t.claudePatch) {
    if (t.status !== 'blocked') throw new Error(unavailable)
    const after = checkedCodeChange(p, t, issue)
    return {
      record: issue,
      generation: requestDigest(after),
      finalReview,
      finalAttempt,
      after,
      codeCheckout: after.cwd,
    }
  }
  const after = attempt.after
  if (
    after?.dirty !== false ||
    after.error ||
    !after.branch ||
    !after.revision ||
    (attempt.provider ?? 'codex') !== 'codex'
  )
    throw new Error(unavailable)

  const generation = finalGeneration(p, t, issue, attempt)
  return { record: issue, generation, finalReview, finalAttempt, after }
}

export function finalGeneration(p, t, issue, attempt) {
  const after = attempt.after
  return requestDigest([
    p.id,
    t.id,
    assignmentVersion(t),
    issue.id,
    issue.at,
    issue.result,
    attempt.id,
    attempt.turn,
    attempt.endedAt,
    attempt.cwd,
    after.branch,
    after.revision,
  ])
}

export function checkFinalRevision(target, state) {
  const after = target.after
  if (
    after &&
    (after.branch !== state.branch ||
      after.revision !== state.revision ||
      (target.codeCheckout && after.identity !== state.identity))
  )
    throw new Error('The checkout is no longer on the reviewed branch and final revision.')
}

export function finalPass(p, target, id) {
  const { record, generation, finalReview, finalAttempt } = target
  const row = passingRun(p, record, generation, target.codeCheckout)
  if (
    !row ||
    row.id !== id ||
    row.finalReview !== finalReview ||
    row.finalAttempt !== finalAttempt ||
    row.startedAt < record.at ||
    row.endedAt > Date.now()
  )
    throw new Error('Review the latest final check. It must pass before you can accept this result.')
  checkFinalRevision(target, row)
  return row
}

export async function checkRepairRevision(t, state) {
  const repair = t.ciRepair
  if (!repair) return
  const invalid = 'CI repair needs a new clean commit descended from the tested revision on the same branch.'
  if (
    state.branch !== repair.branch ||
    state.identity !== repair.identity ||
    state.revision === repair.revision
  )
    throw new Error(invalid)
  try {
    await git(state.cwd, [
      '--no-replace-objects',
      'merge-base',
      '--is-ancestor',
      repair.revision,
      state.revision,
    ])
    const trees = (
      await git(state.cwd, [
        '--no-replace-objects',
        'rev-parse',
        '--revs-only',
        '--end-of-options',
        repair.revision + '^{tree}',
        state.revision + '^{tree}',
      ])
    )
      .trim()
      .split('\n')
    if (trees.length !== 2 || trees[0] === trees[1]) throw new Error(invalid)
  } catch {
    throw new Error(invalid)
  }
}
