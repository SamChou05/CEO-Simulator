import { saveDraft } from '../runtime-writes.mjs'
import { id } from '../store.mjs'
import { check } from '../validation.mjs'
import { usageAction } from './budget.mjs'

const fields = new Map([
  ['usageLimits', ['concurrent', 'turns', 'peer']],
  ['usageRenew', ['root', 'total']],
  ['usageMissionIncrease', ['missionId', 'total', 'turnLimit', 'additional']],
])
export const isBudgetAction = (type) => fields.has(type)

// Detach only what usageAction writes. Active runs, requests and meters
// retain their identities, even while a turn/start reply is pending.
function budgetDraft(p, a) {
  const draft = { ...p }
  if (a.type === 'usageMissionIncrease') {
    draft.missions = p.missions?.map((m) => (m.id === a.missionId ? { ...m } : m))
  } else if (p.usage) {
    draft.usage = { ...p.usage }
    if (a.type === 'usageRenew' && Object.hasOwn(p.usage.roots, a.root)) {
      draft.usage.roots = { ...p.usage.roots, [a.root]: { ...p.usage.roots[a.root] } }
      draft.usage.waits = { ...p.usage.waits }
    }
  }
  return draft
}

// A retry can arrive after the released turn has consumed its allowance.
// Match the original decision before checking the current queue or totals.
export function commitBudget(p, a, coordinator, op) {
  const usageRequest = JSON.stringify([a.type, ...fields.get(a.type).map((name) => a[name])])
  const prior = p.calls[op]
  if (prior) {
    check(prior.usageRequest === usageRequest, 'This request key already belongs to a different action.')
    return
  }

  const draft = budgetDraft(p, a)
  const text = usageAction(draft, a)
  const usage = { action: a.type }
  if (a.type === 'usageMissionIncrease') usage.root = 'mission:' + a.missionId
  if (a.type === 'usageRenew') usage.root = a.root
  const event = { id: id(), at: Date.now(), worker: null, kind: 'settings', text, usage }
  const receipt = { usageRequest }
  draft.calls = { ...p.calls, [op]: receipt }
  draft.events = [event, ...p.events].slice(0, 200)

  // The project row, receipt and history must commit before any observer
  // or subsequent queue pump can see a larger allowance.
  saveDraft(coordinator, p, draft, [event])
  if (a.type === 'usageMissionIncrease') p.missions = draft.missions
  else p.usage = draft.usage
  p.calls[op] = receipt
  p.events = draft.events
  try {
    coordinator.changed()
    coordinator.pump(p)
  } catch (cause) {
    // A subsequent queue write can fail independently of the decision.
    throw new Error('Budget saved. Relay could not finish refreshing the queue. Review queued work.', {
      cause,
    })
  }
  if (coordinator.runtimeWrites?.hold(p))
    throw new Error('Budget saved. Retry saving pending activity before new work can start.')
}
