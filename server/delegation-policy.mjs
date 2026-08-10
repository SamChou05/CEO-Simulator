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
  const { mode, limit } = policy
  return (
    Object.keys(policy).every((key) => key === 'mode' || key === 'limit') &&
    ['off', 'existing', 'project'].includes(mode) &&
    (limit === undefined || (mode !== 'off' && Number.isInteger(limit) && limit >= 1 && limit <= 50))
  )
}

// An omitted edit must preserve the constraint, including when work moves
// to a different agent. Reset is an explicit choice by the developer.
export function delegationFields(p, worker, action, task = action) {
  check(action.delegatedByLead === undefined, 'Relay records the source of a delegated task.')
  const policy = action.delegation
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
  const { mode, limit } = policy
  const reset = mode === 'project' && limit === undefined
  return { delegation: reset ? undefined : { mode, ...(limit !== undefined && { limit }) } }
}

// Committed children are the durable ledger. Cancellation, failure and
// reassignment never refund a slot. Older children lack provenance, so
// count them conservatively. Only confirmed manual assignments are exempt.
function allowance(p, task) {
  const policy = task.delegation
  if (policy === undefined) return { mode: 'project' }
  if (!valid(policy)) return { mode: 'off' }
  const { mode, limit } = policy
  if (limit === undefined) return { mode }
  let used = 0
  for (const child of p.tasks) {
    if (child.parent === task.id && child.delegatedByLead !== false) used++
  }
  return { mode, limit, used, remaining: Math.max(0, limit - used) }
}

// Caller checks the live role, turn and review authority. Recompute before
// registering an isolated worker, since another call can commit meanwhile.
export function checkDelegation(p, task, fresh) {
  const scope = allowance(p, task)
  check(scope.mode !== 'off', 'Automatic delegation is disabled for this assignment.')
  check(scope.remaining !== 0, 'This assignment has reached its lifetime delegation limit.')
  check(!fresh || scope.mode === 'project', 'This assignment can delegate only to existing workers.')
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
  const delegate = delegation.mode !== 'off' && delegation.remaining !== 0
  const newWorkerSlots =
    delegate && delegation.mode === 'project' && slots
      ? Math.min(slots(), delegation.remaining ?? Infinity)
      : 0
  return { delegate, delegation, newWorkerSlots }
}
