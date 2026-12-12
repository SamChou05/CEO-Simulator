import { createHash } from 'node:crypto'
import { recipientKey } from '../delegation-target.mjs'
import { resolveTurnSettings } from '../turn-settings.mjs'
import { check } from '../validation.mjs'
import { availableSlots, receivesDelegation } from '../worker-profiles.mjs'

// A top-level stage on the lead can delegate with project authority. Bind
// eligible identities and creation policy, not live reservations or activity.
export function delegationScope(p, lead, catalog) {
  const recipients = p.workers
    .filter((w) => !w.archived && w.id !== lead.id && receivesDelegation(w))
    .map((w) => recipientKey(p, w))
    .sort()
  const slots = availableSlots(p, 0)
  // Each automatically delegated child inherits the project's review policy.
  return [
    recipients,
    slots,
    recipients.length || slots ? !!p.defaultReview : null,
    slots ? [!!p.isolated, p.cwd, p.branch, resolveTurnSettings(p, {}, catalog)] : null,
  ]
}

// Review only what can affect this assignment. Avatar changes, queue state,
// usage, and defaults overridden by the owner must not interrupt editing.
export function missionVersion(p, w, catalog) {
  const scope = [
    p.id,
    recipientKey(p, w),
    w.instructions || '',
    w.goal?.revision,
    w.goal?.text,
    resolveTurnSettings(p, w, catalog),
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
