import { revisionFeedback } from '../../server/revision-input.mjs'
import { peerHold } from '../../server/recovery/peer-hold.mjs'
import { unique } from '../records'
import type { Project } from '../types'
import type { OriginalTask } from './OriginalResult'
import type { Hold } from './PeerHold'

// A task's assignment version doesn't change when its agent receives a
// message. Resolve the selected attempt again against the current snapshot.
// null means the snapshot cannot corroborate an inspection.
export function reviewPeers(
  p: Project,
  { target, thread }: OriginalTask,
  revisionProof?: string,
): Hold | undefined | null {
  if (p.demo || p.activityStale || p.storageHold) return null
  const task = unique(p.tasks, target.task)
  const owner = unique(p.workers, target.worker)
  const attempt = task?.attempts?.at(-1)
  if (
    !task ||
    !owner ||
    !attempt ||
    task.assignmentVersion !== target.expectedAssignmentVersion ||
    task.worker !== owner.id ||
    attempt.worker !== owner.id ||
    owner.codex !== thread ||
    (attempt.accountId ?? 'default') !== (owner.accountId ?? 'default') ||
    attempt.id !== target.attempt ||
    attempt.turn !== target.turn ||
    unique(task.attempts ?? [], target.attempt) !== attempt
  )
    return null
  // The server binds the prior review and checkout at dispatch and verifies
  // them again on Send. Only exempt this exact, still-current continuation.
  const binding = attempt.recovery
  if (
    revisionProof !== undefined &&
    (typeof revisionProof !== 'string' ||
      !/^[0-9a-f]{64}$/.test(revisionProof) ||
      binding?.revision !== revisionProof ||
      binding.thread !== thread ||
      binding.task !== task.id ||
      binding.version !== task.assignmentVersion ||
      task.attempts?.length !== 2 ||
      !revisionFeedback(task))
  )
    return null
  return peerHold(p, task, attempt, revisionProof !== undefined)
}
