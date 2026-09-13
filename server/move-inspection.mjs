import { assignmentVersion } from './assignment-version.mjs'
import { identifier } from './attempt-evidence.mjs'
import { changedPaths } from './handoff-files.mjs'

const commit = (s) => typeof s === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s) && !/^0+$/.test(s)

// A reassignment can pin a later source HEAD. Never substitute the previous
// turn's final observation, or open its historical checkout during inspection.
export function moveRequirement(task) {
  const pin = task.moveCommit
  const { revision, base, worker, attempt, identity, branch, files, count } = pin
  const rows = task.attempts?.filter((a) => a.id === attempt) ?? []
  const source = rows[0]
  if (
    task.planOnly ||
    worker !== task.worker ||
    !identifier(attempt) ||
    rows.length !== 1 ||
    !['interrupted', 'failed'].includes(source.status) ||
    source.planning ||
    !identifier(source.worker) ||
    source.worker === worker ||
    !identifier(branch) ||
    !commit(revision) ||
    !commit(base) ||
    revision.length !== base.length ||
    base === revision ||
    typeof identity !== 'string' ||
    !/^[a-f0-9]{64}$/.test(identity) ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 8192 ||
    !Array.isArray(files) ||
    files.length > Math.min(count, 12) ||
    !files.every((f) => typeof f === 'string' && f && f.length <= 512)
  )
    throw new Error('The reassignment commit or source attempt is unavailable. Review the task history.')
  return {
    row: {
      task: task.id,
      worker: source.worker,
      attempt,
      revision,
      base,
      move: { version: assignmentVersion(task), branch },
    },
    ref: { dep: { id: task.id, title: 'Reassignment' }, revision, base, intervals: [[base, revision]] },
    pin: { identity, branch, files: [...files] },
  }
}

// Only index the paths already visible in the reviewed selection. Never
// return paths from the rest of the destination or the raw Git diagnostics.
export async function moveDifferences(state, requirement, status, budget) {
  if (status === 'present') return []
  if (!['changed', 'missing'].includes(status) || performance.now() >= budget.until) return
  try {
    const different = await changedPaths(state.cwd, requirement.ref.revision, state.revision)
    if (different.size > 8192 || performance.now() > budget.until) return
    return requirement.pin.files.flatMap((name, i) => (different.has(name) ? [i] : []))
  } catch {
    // Commit ancestry can still be conclusive without a file comparison.
  }
}
