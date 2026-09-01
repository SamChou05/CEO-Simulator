import { saveDraft } from '../runtime-writes.mjs'
import { id } from '../store.mjs'
import { check } from '../validation.mjs'
import { ledger, limitsOf, usageAction } from './budget.mjs'
import { changeCeiling } from './ceiling.mjs'

const fields = new Map([
  ['usageLimits', ['concurrent', 'turns', 'peer']],
  [
    'usageCeiling',
    [
      'root',
      'expectedRevision',
      'expectedAssignmentVersion',
      'expectedWorker',
      'total',
      'turnLimit',
      'nextLimit',
    ],
  ],
  ['usageRenew', ['root', 'total']],
  ['usageMissionIncrease', ['missionId', 'total', 'turnLimit', 'additional']],
])
export const isBudgetAction = (type) => fields.has(type)

// Detach only what usageAction writes. Active runs, requests and meters
// retain their identities, even while a turn/start reply is pending.
function budgetDraft(p, a) {
  const draft = { ...p }
  if (p.usage) draft.usage = { ...p.usage }
  if (a.type === 'usageMissionIncrease') {
    draft.missions = p.missions?.map((m) => (m.id === a.missionId ? { ...m } : m))
  } else if (a.type === 'usageRenew' && p.usage && Object.hasOwn(p.usage.roots, a.root)) {
    draft.usage.roots = { ...p.usage.roots, [a.root]: { ...p.usage.roots[a.root] } }
    draft.usage.waits = { ...p.usage.waits }
  }
  return draft
}

// A retry can arrive after the released turn has consumed its allowance.
// Match the original decision before checking the current queue or totals.
export function commitBudget(p, a, coordinator, op) {
  const edit = a.type === 'usageLimits'
  const ceiling = a.type === 'usageCeiling'
  const reviewed = edit && a.expectedRevision !== undefined
  const names = fields.get(a.type)
  // Fingerprint only the submitted edits, in canonical order, before merging
  // with current values. Earlier receipts used a fixed positional tuple.
  const changes = reviewed && names.filter((name) => Object.hasOwn(a, name))
  const usageRequest = JSON.stringify(
    changes
      ? [a.type, a.expectedRevision, changes.map((name) => [name, a[name]])]
      : [a.type, ...names.map((name) => a[name])],
  )
  const prior = p.calls[op]
  if (prior) {
    check(prior.usageRequest === usageRequest, 'This request key already belongs to a different action.')
    return prior.result
  }

  // Only explicit decisions advance this revision. A renewal can change the
  // review even when all three limits are identical. Activity alone cannot.
  const revision = p.usage?.limitRevision ?? 0
  check(
    Number.isSafeInteger(revision) && revision >= 0 && Number.isSafeInteger(revision + 1),
    'Invalid budget revision.',
  )
  if (edit || ceiling) {
    // Older clients can initialize an untouched project, never replace a saved policy.
    const initial = edit && a.expectedRevision === undefined && !p.usage?.limits && revision === 0
    check(
      initial || a.expectedRevision === revision,
      'Project limits or allowances changed. Review the current limits before saving.',
    )
  }
  const draft = budgetDraft(p, a)
  if (changes) check(changes.length > 0, 'Choose a limit to change.')
  const text = ceiling ? changeCeiling(draft, a) : usageAction(draft, reviewed ? { ...limitsOf(p), ...a } : a)
  ledger(draft).limitRevision = revision + 1
  // Existing activity readers group limit edits. Only an assignment edit
  // carries a root in that category.
  const usage = { action: ceiling ? 'usageLimits' : a.type }
  if (a.type === 'usageMissionIncrease') usage.root = 'mission:' + a.missionId
  if (ceiling || a.type === 'usageRenew') usage.root = a.root
  const event = { id: id(), at: Date.now(), worker: null, kind: 'settings', text, usage }
  const receipt = { usageRequest, ...((edit || ceiling) && { result: revision + 1 }) }
  draft.calls = { ...p.calls, [op]: receipt }
  draft.events = [event, ...p.events].slice(0, 200)

  // The project row, receipt and history must commit before any observer
  // or subsequent queue pump can see a larger allowance.
  saveDraft(coordinator, p, draft, [event])
  if (a.type === 'usageMissionIncrease') p.missions = draft.missions
  p.usage = draft.usage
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
  return receipt.result
}
