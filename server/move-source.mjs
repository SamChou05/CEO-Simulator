import { noCheckout } from './agent-modules.mjs'
import { identifier } from './attempt-evidence.mjs'

// Both the browser and the coordinator use the last attempt on the current
// owner. An older attempt cannot stand in for the one the developer reviewed.
export function moveSourceAttempt(p, task) {
  const prior = task?.attempts?.at(-1)
  if (
    p.demo ||
    !task ||
    task.planOnly ||
    !['interrupted', 'failed'].includes(task.status) ||
    typeof prior?.id !== 'string' ||
    !prior.id ||
    !['interrupted', 'failed'].includes(prior.status) ||
    prior.worker !== task.worker ||
    task.attempts.filter((a) => a.id === prior.id).length !== 1 ||
    p.workers.some((w) => w.run?.task === task.id)
  )
    return
  return prior.id
}

// An interrupted turn may have no final observation. Never substitute the
// starting revision or the current branch for that missing evidence.
export function checkoutObservation(state) {
  if (
    !state ||
    state.error ||
    !identifier(state.branch) ||
    typeof state.dirty !== 'boolean' ||
    typeof state.revision !== 'string' ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(state.revision) ||
    /^0+$/.test(state.revision)
  )
    return
  return { branch: state.branch, revision: state.revision, dirty: state.dirty }
}

export function canCompareCheckouts(p, task, from, to) {
  if (noCheckout(from) || noCheckout(to)) return false
  const source = from.cwd || p.cwd
  const target = to.cwd || p.cwd
  const attempt = task.attempts?.at(-1)
  return !!(
    source &&
    target &&
    source !== target &&
    from.id !== to.id &&
    !from.archived &&
    !to.archived &&
    !from.run &&
    !to.run &&
    task.worker === from.id &&
    moveSourceAttempt(p, task) &&
    !attempt.planning &&
    attempt.status === task.status &&
    attempt.cwd === source
  )
}
