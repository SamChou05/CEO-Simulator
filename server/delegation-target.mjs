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
