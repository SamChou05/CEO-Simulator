// Keep the browser's first-turn preview and live scheduler in the same order.
// Never reorder the underlying project roster or a worker's task queue.
/**
 * @template {{id:string}} T
 * @param {T[]} rows
 * @param {string} [last]
 */
export function after(rows, last) {
  if (!last) return rows
  const next = rows.findIndex((row) => row.id === last) + 1
  return next && next < rows.length ? [...rows.slice(next), ...rows.slice(0, next)] : rows
}
