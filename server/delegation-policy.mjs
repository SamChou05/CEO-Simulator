import { decisionRefs, decisionWaitReason } from './decision-gates.mjs'
import { recipientKey, shortlistAvailable, validShortlist } from './delegation-target.mjs'
import { isChildReview } from './scheduling.mjs'
import { check } from './validation.mjs'

// A promotion takes effect on the next dispatch. Losing the role revokes
// this turn permanently, including requests still preparing a worktree.
export function turnLead(worker) {
  return !!worker.lead && !worker.archived && worker.run?.leadGrant === true
}

export function revokeLead(worker) {
  worker.lead = false
  if (worker.run) delete worker.run.leadGrant
}

function valid(policy) {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return false
  const { mode, limit, recipients } = policy
  if (mode === 'shortlist' && !validShortlist(recipients)) return false
  return (
    Object.keys(policy).every(
      (key) => key === 'mode' || key === 'limit' || (key === 'recipients' && mode === 'shortlist'),
    ) &&
    ['off', 'existing', 'project', 'shortlist'].includes(mode) &&
    (limit === undefined || (mode !== 'off' && Number.isInteger(limit) && limit >= 1 && limit <= 50))
  )
}

// An omitted edit must preserve the constraint, including when work moves
// to a different agent. Reset is an explicit choice by the developer.
export function delegationFields(p, worker, action, task = action) {
  check(action.delegatedByLead === undefined, 'Relay records the source of a delegated task.')
  const policy = action.delegation
  check(
    action.expectedDelegates === undefined || policy?.mode === 'shortlist',
    'Review the delegation shortlist before saving.',
  )
  if (policy === undefined) return {}
  check(
    !p.demo &&
      !task.parent &&
      !task.planOnly &&
      worker.lead &&
      !worker.archived &&
      worker.id === action.worker,
    'Delegation settings require a top-level assignment on the current project lead. Review the lead and try again.',
  )
  check(
    valid(policy),
    'Choose a delegation mode and an optional whole number from 1 to 50. Off has no limit field.',
  )
  // Coordinator verifies any supplied version before applying an edit.
  check(
    action.type !== 'editTask' || action.expectedAssignmentVersion !== undefined,
    'Reopen this assignment before changing its delegation settings.',
  )
  const { mode, limit, recipients } = policy
  if (mode === 'shortlist') {
    // Bind the review to the roster the developer saw. Only IDs persist.
    const keys = action.expectedDelegates
    check(
      Array.isArray(keys) &&
        keys.length === recipients.length &&
        recipients.every((id, i) => {
          const target = p.workers.find((w) => w.id === id)
          return shortlistAvailable(p, worker.id, target) && recipientKey(p, target) === keys[i]
        }),
      'An agent on the delegation shortlist changed or is unavailable. Review the selected agents again.',
    )
  }
  if (mode === 'project' && limit === undefined) return { delegation: undefined }
  return {
    delegation: {
      mode,
      ...(limit !== undefined && { limit }),
      ...(mode === 'shortlist' && { recipients: [...recipients] }),
    },
  }
}

// Committed children are the durable ledger. Cancellation, failure and
// reassignment never refund a slot. Older children lack provenance, so
// count them conservatively. Only confirmed manual assignments are exempt.
function allowance(p, task) {
  const policy = task.delegation
  if (policy === undefined) return { mode: 'project' }
  if (!valid(policy)) return { mode: 'off' }
  const { mode, limit } = policy
  const scope = { mode }
  if (mode === 'shortlist') {
    scope.recipients = [...policy.recipients]
    scope.eligible = scope.recipients.filter((id) =>
      shortlistAvailable(
        p,
        task.worker,
        p.workers.find((w) => w.id === id),
      ),
    )
  }
  if (limit === undefined) return scope
  let used = task.subagents?.length ?? 0
  for (const child of p.tasks) {
    if (child.parent === task.id && child.delegatedByLead !== false) used++
  }
  return { ...scope, limit, used, remaining: Math.max(0, limit - used) }
}

// A current decision alone is insufficient. This lead must have received
// that exact version on this attempt. A roster refresh cannot renew it.
function decisionHold(p, task, run) {
  const issued = task.attempts?.find((a) => a.id === run.key)?.decisionRefs ?? []
  const current = task.decisionRefs ?? []
  const same =
    Array.isArray(issued) &&
    Array.isArray(current) &&
    issued.length === current.length &&
    current.every((ref, i) => ref && issued[i]?.id === ref.id && issued[i]?.revision === ref.revision)
  const reason = same ? decisionWaitReason(p, task) : 'Required decisions changed after this turn started.'
  if (reason)
    return reason + ' Do not delegate again this turn. Ask the developer to review the lead assignment.'
}

// Caller checks the live role, turn and review authority. Recompute before
// registering an isolated worker, since another call can commit meanwhile.
export function checkDelegation(p, task, target, run, reserved) {
  const hold = decisionHold(p, task, run)
  check(!hold, hold)
  const scope = allowance(p, task)
  check(scope.mode !== 'off', 'Automatic delegation is disabled for this assignment.')
  check(
    scope.remaining !== 0 ||
      (reserved && task.subagents?.includes(reserved) && reserved.status === 'running'),
    'This assignment has reached its lifetime delegation limit.',
  )
  check(target || scope.mode === 'project', 'This assignment can delegate only to existing workers.')
  if (scope.mode === 'shortlist')
    check(
      scope.eligible.includes(target.id),
      'This agent is unavailable or outside the assignment shortlist. Check relay_team for eligible agents.',
    )
  return decisionRefs(p, task.decisionRefs)
}

// Match the authority shown in the active marker, turn instructions and
// relay_team. A child allowance can narrow, never increase project slots.
export function delegationState(p, worker, task, slots) {
  if (
    !turnLead(worker) ||
    worker.run?.planning ||
    !task ||
    task.worker !== worker.id ||
    task.planOnly ||
    isChildReview(p, task)
  )
    return { delegate: false, newWorkerSlots: 0 }
  const delegation = allowance(p, task)
  const delegationHold = decisionHold(p, task, worker.run)
  if (delegationHold) {
    if (delegation.mode === 'shortlist') delegation.eligible = []
    return { delegate: false, newWorkerSlots: 0, delegation, delegationHold }
  }
  const delegate =
    delegation.mode !== 'off' &&
    delegation.remaining !== 0 &&
    (delegation.mode !== 'shortlist' || delegation.eligible.length > 0)
  const newWorkerSlots =
    delegate && delegation.mode === 'project' && slots
      ? Math.min(slots(), delegation.remaining ?? Infinity)
      : 0
  return { delegate, delegation, newWorkerSlots }
}
