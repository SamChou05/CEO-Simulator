// Browser-safe projection of a single project's usageSnapshot. The worker
// binding is immutable. Assignment owners can change, and attempt reports
// overlap the worker meters, so neither is an additional source of usage.
/**
 * @template {{worker: string, active: boolean, turns: number, tokens?: number, partial?: boolean}} Meter
 * @param {{id: string, accountId?: string}[]} workers
 * @param {Meter[]} meters
 * @param {{id: string, name: string}[]} [accounts]
 */
export function accountUsage(workers, meters, accounts = []) {
  if (
    !accounts.some((a) => a.id !== 'default') &&
    !workers.some((w) => w.accountId && w.accountId !== 'default')
  )
    return

  const names = new Map(accounts.map((a) => [a.id, a.name]))
  if (!accounts.length) names.set('default', 'Default')
  /** @type {Map<string, string | undefined>} */
  const bindings = new Map()
  let legacy = false
  for (const w of workers) {
    const { accountId: id = 'default' } = w
    if (w.accountId === undefined) legacy = true
    bindings.set(w.id, bindings.has(w.id) && bindings.get(w.id) !== id ? undefined : id)
  }

  /** @param {string | undefined} id */
  function row(id) {
    const label = id == null ? 'Unknown account' : (names.get(id) ?? `Unavailable · ${id}`)
    return {
      id,
      label,
      active: 0,
      turns: 0,
      tokens: /** @type {number | undefined} */ (undefined),
      partial: false,
    }
  }
  /** @type {Map<string | undefined, ReturnType<typeof row>>} */
  const groups = new Map()
  for (const id of names.keys()) groups.set(id, row(id))
  /** @type {Map<string, string>} */
  const labels = new Map()
  // A worker meter is cumulative, even when several assignments refer to it.
  const unique = [...new Map(meters.map((m) => [m.worker, m])).values()]
  for (const m of unique) {
    const id = bindings.get(m.worker)
    const group = groups.get(id) ?? row(id)
    groups.set(id, group)
    labels.set(m.worker, group.label)
    if (m.active) group.active++
    group.turns += m.turns
    if (m.tokens != null) group.tokens = (group.tokens ?? 0) + m.tokens
    if (m.partial || (m.turns > 0 && m.tokens == null)) group.partial = true
  }
  return { rows: [...groups.values()], labels, legacy, meters: unique }
}
