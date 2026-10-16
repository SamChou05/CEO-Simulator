import { messageAuthor } from './worker-location.mjs'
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

function rememberName(names, worker) {
  const name = worker.name.toLowerCase()
  names.set(name, names.has(name) && names.get(name) !== worker.id ? null : worker.id)
  return name
}

// Delivered context may expose a name absent from the current team, e.g.
// a deferred handoff from an archived thread. Do not give it to a namesake.
export function rememberPeerAuthor(p, run, message) {
  const seen = rosters.get(run)
  if (!seen) return
  const { worker } = messageAuthor(p, message)
  if (!worker) return
  if (worker.archived || !seen.ids.has(worker.id)) seen.names.set(worker.name.toLowerCase(), null)
  else rememberName(seen.names, worker)
  return worker
}

export function rememberDelegates(p, run) {
  if (!run || run.planning) return
  // Peer messages follow identity. Delegation also depends on the role and checkout.
  // A refresh can race a send the model already composed. Keep every name
  // bound for this turn. A reused or ambiguous name requires an exact ID.
  const names = new Map(rosters.get(run)?.names)
  const delegates = run.leadGrant ? new Map() : undefined
  const ids = new Set()
  for (const w of p.workers) {
    if (w.archived || typeof w.name !== 'string') continue
    ids.add(w.id)
    const name = rememberName(names, w)
    if (delegates) delegates.set(name, delegates.has(name) ? null : recipientKey(p, w))
  }
  rosters.set(run, { names, ids, delegates })
}

// Keep ordinary team responses small. Include IDs if a previously observed
// name is now ambiguous, reused, or collides with a different worker's ID.
export function needsPeerIds(p, run) {
  const seen = rosters.get(run)
  return (
    !!seen &&
    p.workers.some((w) => {
      if (w.archived || typeof w.name !== 'string') return false
      const name = w.name.toLowerCase()
      return (
        (seen.names.has(name) && seen.names.get(name) !== w.id) || (seen.ids.has(w.name) && w.name !== w.id)
      )
    })
  )
}

export function checkToolTarget(p, run, name, target) {
  const delegates = rosters.get(run)?.delegates
  check(
    delegates && delegates.get(name.toLowerCase()) === recipientKey(p, target),
    'The delegation target changed. Check relay_team and choose the recipient again.',
  )
}

// A steer inherits the running turn's roster. Do not advertise an ID
// previously shown as another worker's name, or grant a later joiner
// access by rendering the hint. checkPeerTarget still validates the send.
export function peerReplyAddressKind(p, worker, run) {
  const seen = rosters.get(run)
  if (run && !seen?.ids.has(worker.id)) return
  const usable = (key) => {
    const name = key.toLowerCase()
    if (seen?.names.has(name) && seen.names.get(name) !== worker.id) return false
    return !p.workers.some(
      (w) =>
        w !== worker &&
        (w.id === key || (!w.archived && typeof w.name === 'string' && w.name.toLowerCase() === name)),
    )
  }
  if (/^[a-zA-Z0-9_-]{1,128}$/.test(worker.id) && usable(worker.id)) return 'id'
  if (usable(worker.name)) return 'name'
}

// relay_send accepts a thread name, while post also accepts exact IDs.
// Never let ID precedence silently redirect a name the agent saw.
export function checkPeerTarget(p, worker, key) {
  const seen = rosters.get(worker.run)
  const stale = worker.imported
    ? 'Message recipient changed or unavailable. Review the team before retrying.'
    : 'Message recipient changed or unknown. Check relay_team and send to the intended agent’s exact ID if shown.'
  check(typeof key === 'string' && key.trim(), stale)
  const name = key.toLowerCase()
  const named = (w) => !w.archived && typeof w.name === 'string' && w.name.toLowerCase() === name
  const exact = p.workers.find((w) => w.id === key)
  if (exact) {
    check(
      !p.workers.some((w) => w !== exact && named(w)),
      'Ambiguous recipient. The name matches another agent’s ID. Check relay_team before retrying.',
    )
  }
  // All submitted Codex turns capture settings and a roster. Direct
  // callers without a dispatched turn still go through post's active checks.
  if (!seen) return check(!worker.run?.settings, stale)
  if (exact && !seen.names.has(name)) return check(seen.ids.has(key), stale)
  const target = exact ?? p.workers.find(named)
  check(target?.id && seen.names.get(name) === target.id, stale)
}
