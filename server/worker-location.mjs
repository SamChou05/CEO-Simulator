import { noCheckout } from './agent-modules.mjs'
import { humanMessage } from './message-source.mjs'
import { identifier } from './attempt-evidence.mjs'

// Shared by the dispatch prompt, queue preview and checkout checks.
export function owner(p, key) {
  const worker = p.workers.find((w) => w.id === key)
  if (!worker) throw new Error('Thread not found')
  return worker
}

// Neither roster order nor archiving one conflicting record proves who owns
// a persisted queue. All of its addresses are exact worker IDs.
export function uniqueWorker(p, key) {
  if (!identifier(key)) return
  let match
  for (const worker of p.workers) {
    if (worker.id !== key) continue
    if (match) return
    match = worker
  }
  return match
}

// A saved message may outlive its sender. Never infer authorship by name,
// roster order or archive status. Legacy human messages have no from field.
export function messageAuthor(p, message) {
  if (humanMessage(message)) return { name: 'You', human: true }
  const worker = uniqueWorker(p, message.from)
  if (worker && typeof worker.name === 'string' && worker.name.trim()) return { name: worker.name, worker }
  return { name: 'Unavailable sender' }
}

export const nameOf = (p, key) => uniqueWorker(p, key)?.name || 'Unavailable agent'
export const checkout = (p, w) => (noCheckout(w) ? undefined : w?.cwd || p.cwd)
// Binding still verifies the project root. Only workers with file access
// reserve that checkout against other turns, reviewed checks and recovery.
export const reservationCheckout = (p, w) =>
  w.provider === 'claude' || noCheckout(w) ? null : checkout(p, w)
export const locationOf = (p, w) =>
  w?.provider === 'claude'
    ? 'text only (no checkout)'
    : noCheckout(w)
      ? 'no checkout'
      : w?.cwd
        ? 'isolated branch ' + w.branch + ' at ' + w.cwd
        : 'shared checkout ' + p.branch
export const sameCheckout = (p, w, key) =>
  !noCheckout(w) && !noCheckout(owner(p, key)) && checkout(p, w) === checkout(p, owner(p, key))
