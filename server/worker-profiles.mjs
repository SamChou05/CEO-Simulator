import { id } from './store.mjs'
import { check, required } from './validation.mjs'

// Resolve an inherited model for validation only. A blank saved model must
// still follow future defaults. Preserve unchanged choices on older workers.
function preferences(a, existing = {}, { models, defaultModel }, inheritedModel) {
  const model = a.model ?? existing.model ?? ''
  const effort = a.effort ?? existing.effort ?? ''
  check(typeof model === 'string' && typeof effort === 'string', 'Model and effort must be text')
  const selected = models?.find((x) => x.id === (model || inheritedModel || defaultModel))
  check(!model || selected || existing.model === model, 'Choose a model from the current Codex account')
  check(
    !effort ||
      selected?.efforts?.includes(effort) ||
      (effort === existing.effort && model === existing.model),
    'Choose a supported reasoning effort',
  )
  return { model, effort }
}

export function projectPreferences(p, a, catalog) {
  return preferences(a, p, catalog)
}

export function checkLead(p, a) {
  if (a.expectedLeadId === undefined) return
  const current = p.workers.find((w) => w.lead && !w.archived)
  check(
    (current?.id ?? null) === a.expectedLeadId,
    'The project lead changed. Review the current lead before saving.',
  )
}

// Existing profiles predate the per-recipient choice.
export const receivesDelegation = (worker) =>
  worker.receiveDelegation === undefined || worker.receiveDelegation === true

export function checkDelegationChoice(worker, expected) {
  check(
    worker && receivesDelegation(worker) === expected,
    'This agent’s delegation setting changed. Review the current setting before saving.',
  )
}

// A remote restore must keep its name available until Codex replies. The
// worker stays archived for dispatch and delegation throughout the request.
const restoring = new WeakSet()
export function reserveRestoreName(w) {
  restoring.add(w)
  return () => restoring.delete(w)
}

export function workerFields(p, a, catalog, except) {
  // Called both before asynchronous setup and at insertion. A different
  // tab may have installed a new lead while a thread was being prepared.
  checkLead(p, a)
  check(
    a.receiveDelegation === undefined || typeof a.receiveDelegation === 'boolean',
    'Choose whether this agent receives assignments from the lead.',
  )
  if (a.expectedReceiveDelegation !== undefined) checkDelegationChoice(except, a.expectedReceiveDelegation)
  const name = required(a.name, 'Name')
  check(
    !p.workers.some(
      (x) =>
        x !== except &&
        (!x.archived || restoring.has(x)) &&
        (x.name.toLowerCase() === name.toLowerCase() || x.id === name),
    ),
    'A worker with this name already exists',
  )
  const role = required(a.role, 'Responsibility')
  const skin = Number(a.skin ?? p.workers.length % 5)
  check(Number.isInteger(skin) && skin >= 0 && skin < 256, 'Choose an avatar')
  const instructions = a.instructions ?? except?.instructions ?? ''
  check(typeof instructions === 'string', 'Instructions must be text')
  return {
    name,
    role,
    skin,
    lead: !!a.lead,
    // Older editors omit this field. Never overwrite a later opt-out on save.
    ...(a.receiveDelegation !== undefined && { receiveDelegation: a.receiveDelegation }),
    ...preferences(a, except, catalog, p.model),
    instructions: instructions.trim(),
  }
}

export function newWorker(p, a, catalog, extra = {}) {
  const w = { receiveDelegation: true, ...workerFields(p, a, catalog), id: a.key || id(), chat: [], ...extra }
  check(!p.workers.some((x) => x.id === w.id), 'Worker already exists')
  return w
}

export function pickActive(p, key, archiving) {
  // Never redirect a stale ID to a different agent with that display name.
  const worker =
    p.workers.find((w) => w.id === key) ||
    p.workers.find((w) => !w.archived && w.name.toLowerCase() === String(key).toLowerCase())
  check(worker && !worker.archived && !archiving.has(worker), 'Choose an active thread')
  return worker
}

export function availableSlots(p, pendingCount) {
  return Math.max(0, (p.workerLimit || 0) - p.workers.filter((w) => !w.archived).length - pendingCount)
}
