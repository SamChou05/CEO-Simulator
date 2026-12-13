// Shared by the dispatch prompt, queue preview and checkout checks.
export function owner(p, key) {
  const worker = p.workers.find((w) => w.id === key)
  if (!worker) throw new Error('Thread not found')
  return worker
}

export const nameOf = (p, key) => p.workers.find((w) => w.id === key)?.name || 'You'
export const checkout = (p, w) => w?.cwd || p.cwd
export const locationOf = (p, w) =>
  w?.cwd ? 'isolated branch ' + w.branch + ' at ' + w.cwd : 'shared checkout ' + p.branch
export const sameCheckout = (p, w, key) => checkout(p, w) === checkout(p, owner(p, key))
