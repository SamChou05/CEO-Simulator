import { assignmentVersion } from '../../assignment-version.mjs'
import { completedAttempt, timestamp } from '../../attempt-evidence.mjs'
import { requestDigest } from '../../request-digest.mjs'
import { check } from '../../validation.mjs'

export const stale = 'The proposal, agent or checkout changed. Review the files again.'

export function proposalProof(p, task, issue) {
  const last = task?.attempts?.at(-1)
  const source = task?.claudePatch
  const match = completedAttempt(p, {
    task: issue?.task,
    worker: issue?.worker,
    attempt: last?.id,
    turn: last?.turn,
  })
  check(
    match &&
      match.task === task &&
      match.attempt === last &&
      task.attempts.length === 1 &&
      match.worker.provider === 'claude' &&
      last.provider === 'claude' &&
      !last.cwd &&
      source &&
      source.account === last.accountId &&
      source.model === last.settings?.model &&
      source.effort === last.settings?.effort &&
      task.review &&
      task.worker === issue.worker &&
      issue.kind === 'review' &&
      issue.result &&
      issue.result === task.result &&
      (issue.turn == null || issue.turn === last.turn) &&
      timestamp(issue.at) &&
      issue.at >= last.endedAt &&
      p.issues.filter((i) => i.id === issue.id || (i.kind === 'review' && i.task === task.id)).length === 1,
    stale,
  )
  return requestDigest([p.id, issue.id, issue.result, assignmentVersion(task), last.id, last.turn])
}

// The provider never owns this worktree. Final checks have to verify the
// Relay-created commit and directory identity, separately from the CLI turn.
export function checkedCodeChange(p, task, issue) {
  const source = proposalProof(p, task, issue)
  const { proof, ...change } = issue.claudeChange || {}
  check(
    proof === requestDigest([source, change]) &&
      change.attempt === task.attempts.at(-1).id &&
      change.identity &&
      change.cwd &&
      change.revision &&
      change.branch,
    stale,
  )
  return change
}
