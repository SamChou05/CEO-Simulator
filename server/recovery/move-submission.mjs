import { accountId } from '../accounts/routing.mjs'
import { assignmentVersion } from '../assignment-version.mjs'
import { recipientKey } from '../delegation-target.mjs'
import { requestDigest } from '../request-digest.mjs'
import { plainMoveSource } from './submission.mjs'

// Rebuild a proof, not another copy of the developer's note. An identical
// rendered prompt from another move must not match this reservation.
export function moveSubmission(p, t, w, a, source = plainMoveSource(p, t, w, a)) {
  if (!source) return
  const { worker, attempt: prior, lineage } = source
  if (
    prior.recovery.version !== assignmentVersion({ ...t, worker: worker.id }) ||
    Object.values(p.calls).some(
      (row) => row?.steer?.attempt === prior.id || row?.run === prior.id || row?.run === a.id,
    )
  )
    return
  const identity = (owner) => [
    recipientKey(p, owner),
    owner.profileRevision,
    accountId(owner),
    owner.codex,
    owner.instructions,
    owner.lead,
  ]
  return requestDigest([
    'plain-move-v1',
    p.id,
    t.id,
    identity(worker),
    identity(w),
    lineage,
    prior.id,
    prior.turn,
    prior.status,
    prior.startedAt,
    prior.endedAt,
    prior.recovery.version,
    a.id,
    a.startedAt,
    a.recovery.version,
    a.moveNote,
  ])
}
