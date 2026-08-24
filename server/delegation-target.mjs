import { check } from './validation.mjs'

// Pin only the identity and workspace shown to the chooser. A recipient's
// queue, live assignments and opt-in are checked independently.
export function recipientKey(p, worker) {
  if (!worker) return
  return JSON.stringify([
    worker.id,
    worker.name,
    worker.role,
    worker.cwd || p.cwd,
    worker.cwd ? worker.branch : p.branch,
  ])
}

// Existing profiles predate the per-recipient choice.
export const receivesDelegation = (worker) =>
  worker.receiveDelegation === undefined || worker.receiveDelegation === true

function shortlistId(id) {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= 256 &&
    id.trim() === id &&
    !/[\x00-\x1f\x7f]/.test(id)
  )
}

export function validShortlist(ids) {
  return (
    Array.isArray(ids) &&
    ids.length >= 1 &&
    ids.length <= 50 &&
    new Set(ids).size === ids.length &&
    Array.from(ids).every(shortlistId)
  )
}

// The tool addresses agents by name. Only an unambiguous name and ID can
// be selected, even though the stored grant follows the ID alone.
export function shortlistAvailable(p, ownerId, candidate) {
  if (!candidate || candidate.archived || candidate.id === ownerId || !shortlistId(candidate.id)) return false
  const name = candidate.name.toLowerCase()
  return (
    !!name.trim() &&
    receivesDelegation(candidate) &&
    p.workers.filter((w) => w.id === candidate.id).length === 1 &&
    p.workers.filter((w) => !w.archived && w.name.toLowerCase() === name).length === 1
  )
}

export function checkManualTarget(p, target, action) {
  check(
    target.id === action.worker && !p.workers.some((w) => w !== target && w.id === target.id),
    'Choose one active agent by ID for this subtask.',
  )
  check(
    action.expectedRecipient === undefined || action.expectedRecipient === recipientKey(p, target),
    'The selected agent changed. Review the agent and checkout before delegating.',
  )
}

// A tool request names a teammate or proposes a new name. Remember which
// names were present on this turn, without persisting rosters in run history.
const rosters = new WeakMap()

export function rememberDelegates(p, run) {
  if (!run?.leadGrant) return
  const names = new Map()
  for (const w of p.workers) {
    if (w.archived) continue
    const name = w.name.toLowerCase()
    names.set(name, names.has(name) ? null : recipientKey(p, w))
  }
  rosters.set(run, names)
}

export function checkToolTarget(p, run, name, target) {
  const seen = rosters.get(run)
  check(
    seen && seen.get(name.toLowerCase()) === recipientKey(p, target),
    'The delegation target changed. Check relay_team and choose the recipient again.',
  )
}
