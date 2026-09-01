import type { Worker } from '../types'

// Two active agents can share a branch and checkout. Keep the same stable
// qualifier in the picker, shelf and recorded retest, even after a reorder.
export function agentLabel(workers: Worker[], worker?: Worker) {
  if (!worker) return
  const others = workers.filter(
    (w) => w.id !== worker.id && w.name.toLowerCase() === worker.name.toLowerCase(),
  )
  if (!others.length) return worker.name
  const short = worker.id.slice(-6)
  const id = others.some((w) => w.id.endsWith(short)) ? worker.id : short
  return worker.name + ' · ' + id
}
