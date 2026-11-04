import { after } from './rotation.mjs'
import { nextDelivery } from '../delivery.mjs'
import { dispatchHead } from '../queue-head.mjs'
import { openIssue } from '../scheduling.mjs'
import { check } from '../validation.mjs'
import { activeHelpers, charge, pendingStart } from './budget.mjs'

// A reservation starts before the first await in Coordinator.start. Count every
// one here, even while an agent pause or a checkout change is still settling.
function occupancy(projects) {
  let occupied = 0
  let connecting = 0
  for (const p of projects) {
    if (p.demo) continue
    occupied += activeHelpers(p).length
    for (const w of p.workers) {
      if (!w.run) continue
      occupied++
      if (pendingStart(p, w)) connecting++
    }
  }
  return { occupied, connecting }
}

export class WorkspaceCapacity {
  #worker = new WeakMap()

  constructor(store) {
    this.store = store
    this.settings = store.capacity?.() ?? { limit: 0, revision: 0 }
  }

  lastWorker(project) {
    return this.settings.limit ? this.#worker.get(project) : undefined
  }

  snapshot(projects) {
    return { ...this.settings, ...occupancy(projects) }
  }

  set(c, key, { limit, expectedRevision }) {
    check(Number.isInteger(limit) && limit >= 0 && limit <= 50, 'Choose a workspace limit from 0 to 50.')
    check(
      Number.isSafeInteger(expectedRevision) && expectedRevision >= 0,
      'Review the workspace limit first.',
    )
    check(key.length <= 256, 'Request key is too long.')
    const revision = expectedRevision + 1
    const prior = this.store.capacity(key)
    if (prior) {
      check(
        prior.revision === revision && prior.limit === limit,
        'The earlier workspace request was different.',
      )
      return revision
    }
    check(this.settings.revision === expectedRevision, 'The workspace limit changed. Review the new value.')
    this.store.saveCapacity(key, revision, limit)
    this.settings = { limit, revision }
    c.changed()
    c.pumpAll(false)
    return revision
  }

  // At the final synchronous dispatch boundary, only already submitted turns
  // take precedence. Lowering the cap while several binds are in flight must
  // neither overspend nor make those reservations block each other forever.
  canSubmit(projects) {
    if (!this.settings.limit) return true
    const { occupied, connecting } = occupancy(projects)
    return occupied - connecting < this.settings.limit
  }

  // Rotate repositories and agents, leaving each agent's own queue in order.
  // Grant one slot per repository per round. A long backlog on the first
  // agent must not starve a later agent carrying a reply for the team.
  // Always visit projects with no room so steering and budget decisions work.
  pump(c) {
    const projects = c.projects.filter((p) => !p.demo)
    const order = after(projects, this.last)
    let free = this.settings.limit - occupancy(projects).occupied
    let granted
    do {
      granted = false
      for (const p of order) {
        let used = false
        const workers = after(p.workers, this.lastWorker(p))
        c.pumpProject(
          p,
          (w) => {
            if (used || free <= 0) return false
            this.last = p.id
            this.#worker.set(p, w.id)
            used = granted = true
            free--
            return true
          },
          workers,
        )
      }
    } while (free > 0 && granted)
  }
}

// Derive only ready queue heads. Never persist a workspace wait in a project
// row, which would make it stale when a different repository releases a slot.
export function workspaceWaits(p, usage, capacity, available) {
  if (!capacity?.limit || capacity.occupied < capacity.limit || p.demo || p.paused || p.storageHold) return
  const busy = new Set(usage.waits.map((wait) => wait.worker))
  for (const t of p.tasks) if (t.status === 'working' || t.status === 'blocked') busy.add(t.worker)
  for (const w of p.workers) {
    if (w.run || w.archived || w.queuePaused || busy.has(w.id) || openIssue(p, w.id) || !available(w))
      continue
    const head = dispatchHead(p, w, nextDelivery(p, w.id), true)
    if (!head || head.issue) continue
    const { task, delivery } = head
    usage.waits.push({
      worker: w.id,
      kind: 'capacity',
      workspace: true,
      reason: 'Waiting for a workspace turn slot.',
      root: charge(p, task, delivery).root,
      ...(task && { task: task.id }),
      ...(delivery && { message: delivery.id }),
    })
  }
}
