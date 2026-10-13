// Older Relay workers and attempts omitted the provider for Codex. A
// configured account can reuse a saved ID without owning its earlier turns.
/**
 * @typedef {{provider?: string, accountId?: string, threadAccountMismatch?: boolean}} Origin
 * @typedef {{id: string, name: string, provider?: string}} Profile
 * @param {string} id
 * @param {Origin} source
 * @param {Profile | undefined} profile
 * @param {Origin} [worker]
 */
export function historicalAccount(id, source, profile, worker = source) {
  const { provider = 'codex' } = source
  const { provider: original = 'codex' } = worker
  const { provider: current = 'codex' } = profile ?? {}
  const name = provider === 'codex' ? 'Codex' : provider === 'claude' ? 'Claude Code' : undefined
  if (!name) return 'Unknown provider · ' + id
  // Keep the existing Default and removed-profile labels for older work.
  if (!profile && provider === 'codex' && !worker.threadAccountMismatch) return
  if (
    profile &&
    !worker.threadAccountMismatch &&
    provider === original &&
    provider === current &&
    (worker.accountId ?? 'default') === id
  )
    return
  return name + ' · ' + id + ' (historical)'
}

// Browser-safe projection of a single project's usageSnapshot. The worker
// binding is immutable. Assignment owners can change, and attempt reports
// overlap the worker meters, so neither is an additional source of usage.
/**
 * @template {{worker: string, active: boolean, turns: number, tokens?: number, partial?: boolean}} Meter
 * @param {({id: string} & Origin)[]} workers
 * @param {Meter[]} meters
 * @param {Profile[]} [accounts]
 */
export function accountUsage(workers, meters, accounts = []) {
  if (
    !accounts.some((a) => a.id !== 'default') &&
    !workers.some((w) => w.accountId && w.accountId !== 'default')
  )
    return

  /** @type {Map<string, Profile | undefined>} */
  const profiles = new Map()
  for (const a of accounts) profiles.set(a.id, profiles.has(a.id) ? undefined : a)
  if (!accounts.length) profiles.set('default', { id: 'default', name: 'Default' })
  /** @type {Map<string, Origin | undefined>} */
  const bindings = new Map()
  let legacy = false
  for (const w of workers) {
    if (w.accountId === undefined) legacy = true
    bindings.set(w.id, bindings.has(w.id) ? undefined : w)
  }

  /** @param {string | undefined} id @param {string} [historical] */
  function row(id, historical) {
    const label =
      id == null ? 'Unknown account' : (historical ?? profiles.get(id)?.name ?? `Unavailable · ${id}`)
    return {
      id,
      ...(historical && { historical: true }),
      label,
      active: 0,
      turns: 0,
      tokens: /** @type {number | undefined} */ (undefined),
      partial: false,
    }
  }
  /** @type {Map<string | undefined, ReturnType<typeof row>>} */
  const groups = new Map()
  for (const id of profiles.keys()) groups.set(id, row(id))
  /** @type {Map<string, string>} */
  const labels = new Map()
  // A worker meter is cumulative, even when several assignments refer to it.
  const unique = [...new Map(meters.map((m) => [m.worker, m])).values()]
  for (const m of unique) {
    const worker = bindings.get(m.worker)
    const id = worker && (worker.accountId === undefined ? 'default' : worker.accountId)
    const historical = worker && id ? historicalAccount(id, worker, profiles.get(id)) : undefined
    const key = historical ? JSON.stringify([id, historical]) : id
    const group = groups.get(key) ?? row(id, historical)
    groups.set(key, group)
    labels.set(m.worker, group.label)
    if (m.active) group.active++
    group.turns += m.turns
    if (m.tokens != null) group.tokens = (group.tokens ?? 0) + m.tokens
    if (m.partial || (m.turns > 0 && m.tokens == null)) group.partial = true
  }
  return { rows: [...groups.values()], labels, legacy, meters: unique }
}
