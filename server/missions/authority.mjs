import { createHash } from 'node:crypto'
import { recipientKey } from '../delegation-target.mjs'
import { turnAuthority } from '../turn-settings.mjs'
import { check } from '../validation.mjs'
import { availableSlots, receivesDelegation } from '../worker-profiles.mjs'

// Treat implicit and explicit Default as the same account. A recipient on
// another account is distinct even when both accounts offer the same model.
function reviewedRecipient(p, w) {
  const key = recipientKey(p, w)
  return w.accountId && w.accountId !== 'default' ? JSON.stringify([key, w.accountId]) : key
}

// A top-level stage on the lead can delegate with project authority. Bind
// the eligible agents and their displayed next-turn settings, including holds.
// Queue activity and overridden project defaults stay out.
export function delegationScope(p, lead, catalog) {
  const recipients = p.workers
    .filter((w) => !w.archived && w.id !== lead.id && receivesDelegation(w))
    .map((w) => JSON.stringify([reviewedRecipient(p, w), turnAuthority(p, w, catalog)]))
    .sort()
  const slots = availableSlots(p, 0)
  // A newly created agent inherits the lead's account and project defaults.
  // The lead's personal model and effort overrides apply only to its own turn.
  const { accountId } = lead
  return [
    recipients,
    slots,
    recipients.length || slots ? !!p.defaultReview : null,
    slots ? [!!p.isolated, p.cwd, p.branch, turnAuthority(p, { accountId }, catalog)] : null,
    ...(slots && accountId && accountId !== 'default' ? [accountId] : []),
  ]
}

// Review only what can affect this assignment. Avatar changes, queue state,
// usage, and defaults overridden by the owner must not interrupt editing.
export function missionVersion(p, w, catalog) {
  const scope = [
    p.id,
    reviewedRecipient(p, w),
    w.instructions || '',
    ...(w.definitionRevision ? [w.definitionRevision] : []),
    w.goal?.revision,
    w.goal?.text,
    turnAuthority(p, w, catalog),
    w.lead ? delegationScope(p, w, catalog) : null,
  ]
  return createHash('sha256').update(JSON.stringify(scope)).digest('hex')
}

export function checkMissionOwners(p, steps, expected, coordinator) {
  if (expected === undefined) return // Older clients didn't send owner versions.
  const changed = 'Agent settings changed. Review the current owners before launching.'
  const remaining = new Set(steps.map((step) => step.worker))
  check(Array.isArray(expected) && expected.length === remaining.size, changed)
  const catalog = coordinator.modelCatalog()
  for (const pin of expected) {
    check(remaining.delete(pin?.id), changed)
    const matches = p.workers.filter((w) => w.id === pin.id)
    check(
      matches.length === 1 && !matches[0].archived && pin.version === missionVersion(p, matches[0], catalog),
      changed,
    )
  }
}
