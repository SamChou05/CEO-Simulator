import { passingCheck } from './checks/requirements.mjs'
import { decisionWaitReason } from './decision-gates.mjs'

// Task graph rules operate on project state alone. The coordinator persists
// changes and decides when a ready assignment can start a Codex turn.
export function owner(p, key) {
  const worker = p.workers.find((w) => w.id === key)
  if (!worker) throw new Error('Thread not found')
  return worker
}

export function task(p, key) {
  const assignment = p.tasks.find((t) => t.id === key)
  if (!assignment) throw new Error('Task not found')
  return assignment
}

export const terminal = (t) => ['completed', 'cancelled'].includes(t.status)
export const waiting = (p, key) =>
  p.messages.filter((m) => m.from === key && m.kind === 'question' && m.state !== 'acted' && !m.dismissed)

export function validateDeps(p, deps, self) {
  if (!Array.isArray(deps)) throw new Error('Dependencies must be a list of tasks')
  const seen = new Set()
  function inspect(key) {
    if (key === self) throw new Error('This would create a circular dependency')
    if (seen.has(key)) return
    seen.add(key)
    const t = task(p, key)
    if (t.status === 'cancelled') throw new Error('Choose a prerequisite that has not been cancelled')
    t.deps.forEach(inspect)
    // A lead waits for its children once it finishes planning. Count this
    // implicit dependency even before it has entered the waiting state.
    p.tasks.filter((child) => child.parent === t.id && !terminal(child)).forEach((child) => inspect(child.id))
  }
  deps.forEach(inspect)
  return [...new Set(deps)]
}

export function waitForChildren(p, t) {
  const children = p.tasks.filter((x) => x.parent === t.id && !t.deps.includes(x.id))
  if (!children.length) return false
  t.deps.push(...children.map((x) => x.id))
  t.status = 'waiting'
  t.continuation = 'Review delegated results and finish. Do not re-delegate.'
  return true
}

export function schedule(p) {
  for (const t of p.tasks) {
    if (['queued', 'waiting'].includes(t.status)) {
      const run = (t.codeDeps?.length || t.requireCheck) && owner(p, t.worker).run
      const checking = run?.checking && run.task === t.id
      const waitingOnPeer = t.peer && waiting(p, t.worker).some((m) => m.task === t.id)
      const satisfied = t.deps.every((k) => {
        const dep = task(p, k)
        // A cancelled dependency is not a success. A lead reviewing its own
        // children must still receive the cancellation in its final report.
        return dep.status === 'completed' || (dep.parent === t.id && dep.status === 'cancelled')
      })
      t.status =
        !waitingOnPeer &&
        satisfied &&
        !checking &&
        !t.waitReason &&
        (!t.requireCheck || passingCheck(p, t)) &&
        !(t.decisionRefs?.length && decisionWaitReason(p, t))
          ? 'queued'
          : 'waiting'
    } else delete t.waitReason
  }
}
