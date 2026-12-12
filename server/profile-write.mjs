import { createHash } from 'node:crypto'
import { revokeLead } from './delegation-policy.mjs'
import { matchesDefaults } from './project-defaults.mjs'
import { saveDraft } from './runtime-writes.mjs'
import { owner } from './scheduling.mjs'
import { id } from './store.mjs'
import { check } from './validation.mjs'
import { setWorkerGoal } from './worker-goals.mjs'
import {
  checkDelegationChoice,
  newWorker,
  projectPreferences,
  receivesDelegation,
  workerFields,
} from './worker-profiles.mjs'

const actions = new Set(['worker', 'editWorker', 'workerGoal', 'limits'])
export const isProfileWrite = (type) => actions.has(type)

// The same transport key must never confirm a different creation request,
// especially a different source reply. Hash names and instructions instead
// of duplicating them in the receipt log.
const pending = new WeakMap()
function signature(a) {
  const data = JSON.stringify(a, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, value[k]]),
        )
      : value,
  )
  return createHash('sha256').update(data).digest('hex')
}

export function trackProfileWrite(run, a) {
  if (isProfileWrite(a.type)) pending.set(run, signature(a))
}

export function checkProfileReplay(a, receipt, run) {
  const hash = run ? pending.get(run) : receipt.profileRequest
  const conflict = 'This request key belongs to a different action. Review the agent and try again.'
  if (hash) check(isProfileWrite(a.type) && hash === signature(a), conflict)
  // Never treat an old, unbound receipt as a historical fork.
  else check(!a.forkPoint && !(run && isProfileWrite(a.type)), conflict)
}

function event(worker, text, detail) {
  return {
    id: id(),
    at: Date.now(),
    kind: worker ? 'worker' : 'settings',
    text,
    worker,
    ref: worker ?? undefined,
    detail,
  }
}

// Profile changes can transfer authority, change future turn settings or
// install standing instructions. Save those changes, their events and the
// request receipt together before notifying listeners or granting authority.
function commit(c, p, a, result, changes, events) {
  const op = 'action:' + a.key.trim()
  const receipt = { result, profileRequest: signature(a) }
  const draft = {
    ...p,
    ...changes,
    calls: { ...p.calls, [op]: receipt },
    events: [...events].reverse().concat(p.events).slice(0, 200),
  }
  saveDraft(c, p, draft, events)
  p.calls[op] = receipt
  p.events = draft.events
}

export function saveDefaults(c, p, a) {
  check(
    a.expectedDefaults === undefined || matchesDefaults(p, a.expectedDefaults),
    'Project defaults changed. Reload the current defaults before saving.',
  )
  check(Number.isSafeInteger(a.workerLimit) && a.workerLimit >= 0, 'Enter a nonnegative worker limit')
  const next = { ...projectPreferences(p, a, c.modelCatalog()), workerLimit: a.workerLimit }
  if (a.isolated !== undefined) next.isolated = !p.demo && !!a.isolated
  if (a.defaultReview !== undefined) next.defaultReview = !!a.defaultReview
  const text = a.workerLimit
    ? 'Set lead worker limit to ' + a.workerLimit
    : 'Disabled worker creation by the lead'
  commit(c, p, a, undefined, next, [event(null, text)])
  Object.assign(p, next)
  c.changed()
}

export function saveGoal(c, p, a) {
  const matches = p.workers.filter((w) => w.id === a.worker)
  check(matches.length === 1, 'Choose one active agent by ID.')
  const [worker] = matches
  check(!worker.archived && !c.archiving.has(worker), 'Restore the agent before setting its goal.')
  const next = { ...worker }
  const changed = setWorkerGoal(next, a)
  const events = []
  if (changed)
    events.push(
      event(worker.id, (next.goal.text ? 'Updated' : 'Cleared') + ' worker goal · v' + next.goal.revision),
    )
  commit(c, p, a, worker.id, { workers: p.workers.map((w) => (w === worker ? next : w)) }, events)
  if (changed) worker.goal = next.goal
  c.changed()
  return worker.id
}

function writeWorker(c, p, a, worker, fields, events) {
  const creating = a.type === 'worker'
  const revoke = (w) => (fields.lead ? w !== worker : w === worker)
  const workers = p.workers.map((w) => {
    if (w !== worker && !revoke(w)) return w
    const next = { ...w, ...(w === worker && fields) }
    if (revoke(w)) {
      if (w.run) next.run = { ...w.run }
      revokeLead(next)
    }
    return next
  })
  if (creating) workers.push(worker)
  commit(c, p, a, worker.id, { workers }, events)

  // Live RPC requests refer to these exact worker and run objects.
  for (const w of p.workers) if (revoke(w)) revokeLead(w)
  if (creating) p.workers.push(worker)
  else Object.assign(worker, fields)
  c.changed()
  return worker
}

export function registerWorker(c, p, a, extra, isolated = false) {
  const worker = newWorker(p, a, c.modelCatalog(), extra)
  const text = a.fork
    ? 'Forked from ' + owner(p, a.fork).name
    : a.importId
      ? 'Imported Codex thread'
      : 'Joined the project'
  const events = [event(worker.id, text)]
  if (isolated) events.push(event(worker.id, 'Created isolated checkout ' + worker.branch, worker.cwd))
  return writeWorker(c, p, a, worker, worker, events)
}

export async function editWorker(c, p, a) {
  const w = owner(p, a.id)
  let fields = workerFields(p, a, c.modelCatalog(), w)
  if (w.codex && w.name !== fields.name) {
    const previous = receivesDelegation(w)
    await c.client.rpc('thread/name/set', { threadId: w.codex, name: fields.name })
    if (fields.receiveDelegation !== undefined) checkDelegationChoice(w, previous)
    // Recheck names, lead transfer and model compatibility after the RPC.
    fields = workerFields(p, a, c.modelCatalog(), w)
  }
  writeWorker(c, p, a, w, fields, [event(w.id, 'Updated worker profile')])
  return w.id
}
