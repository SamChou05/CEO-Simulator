import { randomUUID } from 'node:crypto'
import { finalPass } from '../checks/final.mjs'
import { latestCheck } from '../checks/requirements.mjs'
import { reviewChanges } from '../project-notes.mjs'
import { requestDigest } from '../request-digest.mjs'
import { phoneConfirmation } from './guard.mjs'

// Never hand a paired client the workspace snapshot or an arbitrary action.
// The list carries only display names, counts and references to choices.
// Require a deliberate inspection before sending any report to this device.
const readable = (s, limit = 200) =>
  typeof s === 'string' &&
  s.length <= limit &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/u.test(s)

function resultChoice(coordinator, p, issue) {
  const row = latestCheck(issue)
  if (!row || issue.kind !== 'review' || issue.stop || issue.request != null || issue.closed) return
  const task = p.tasks.find((t) => t.id === issue.task)
  const owner = p.workers.find((w) => w.id === issue.worker)
  if (
    !task ||
    !owner ||
    !readable(owner.name) ||
    !readable(task.title, 4000) ||
    !readable(task.expected, 4000) ||
    !readable(issue.result, 12000) ||
    !readable(row.name) ||
    !readable(row.branch) ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(row.revision) ||
    reviewChanges(p, task).length
  )
    return
  // Only completed, independently checked Codex attempts can be accepted.
  // No tool permissions, proposals, recovered results or failed checks.
  const target = coordinator.checks.scope(p, task, { finalReview: issue.id, finalAttempt: row.finalAttempt })
  if (target.record !== issue) return
  finalPass(p, target, row.id)
  const card = {
    kind: 'review',
    project: p.name,
    task: task.title,
    worker: owner.name,
    expected: task.expected,
    result: issue.result,
    branch: row.branch,
    revision: row.revision,
    check: row.name,
    checkedAt: row.endedAt,
  }
  const action = { type: 'resolve', project: p.id, id: issue.id, answer: 'Accept result', finalCheck: row.id }
  return { id: requestDigest([action, card, target.generation]), card, action }
}

export function phoneView(coordinator) {
  const projects = []
  const choices = new Map()
  const live = coordinator.projects.filter((p) => !p.demo && p.cwd)
  for (const p of live) {
    if (!readable(p.name) || live.filter((item) => item.id === p.id).length !== 1) continue
    const open = p.issues.filter((i) => !i.closed)
    const project = {
      name: p.name,
      active: p.workers.filter((w) => w.run).length,
      attention: open.length,
      paused: !!p.paused,
      reviews: [],
    }
    projects.push(project)
    // Namesakes are ambiguous without sharing checkout paths. Keep decisions
    // on the desktop in that case, and while durable writes are on hold.
    if (live.filter((item) => item.name === p.name).length !== 1 || coordinator.runtimeWrites.hold(p))
      continue
    if (!p.paused) {
      const action = { type: 'pause', project: p.id, paused: true, expectedRevision: p.queueRevision ?? 0 }
      const card = { kind: 'pause', project: p.name }
      const id = requestDigest([action, card])
      choices.set(id, { action, card })
      project.pause = id
    }
    for (const issue of open) {
      try {
        const choice = resultChoice(coordinator, p, issue)
        if (!choice) continue
        project.reviews.push(choice.id)
        choices.set(choice.id, choice)
      } catch {
        // Invalid or stale evidence stays with the full desktop review.
      }
    }
  }
  return { projects, choices }
}

export async function confirmPhone(coordinator, id, valid) {
  const choice = phoneView(coordinator).choices.get(id)
  if (!choice || !valid()) throw new Error('Review changed')
  await coordinator.action({
    ...choice.action,
    key: randomUUID(),
    [phoneConfirmation]: () => valid() && phoneView(coordinator).choices.has(id),
  })
}
