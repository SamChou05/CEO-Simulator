// Codex app-server v2 RateLimitWindow. Whitelist the three window metrics.
// Neither bucket identifiers nor plan, balance or reset-credit data leave here.
function windows(snapshot) {
  const rows = []
  for (const kind of ['primary', 'secondary']) {
    const { usedPercent, windowDurationMins: minutes, resetsAt } = snapshot?.[kind] ?? {}
    if (!Number.isInteger(usedPercent) || usedPercent < 0 || usedPercent > 100) continue
    rows.push({
      kind,
      usedPercent,
      minutes: Number.isSafeInteger(minutes) && minutes > 0 ? minutes : null,
      // Unix seconds to JS milliseconds. Reject millisecond inputs and out-of-range dates.
      resetsAt:
        Number.isSafeInteger(resetsAt) && resetsAt > 0 && resetsAt <= 253402300799 ? resetsAt * 1000 : null,
    })
  }
  return rows
}

function quotaBuckets(reply) {
  const map = reply?.rateLimitsByLimitId
  const indexed = map && typeof map === 'object' && !Array.isArray(map) ? map : {}
  // rateLimits is the historical single-bucket view. Prefer the indexed
  // equivalent when present, without displaying the same limit twice.
  const legacy = reply?.rateLimits
  const primary = windows(indexed.codex)
  const alias = !primary.length && typeof legacy?.limitId === 'string' ? legacy.limitId : undefined
  const selected = alias !== undefined && Object.hasOwn(indexed, alias) ? windows(indexed[alias]) : primary
  const main = selected.length ? selected : windows(legacy)
  const buckets = main.length ? [{ label: 'Codex', windows: main }] : []
  let extra = 0
  for (const key in indexed) {
    if (!Object.hasOwn(indexed, key) || key === 'codex' || key === alias) continue
    const rows = windows(indexed[key])
    if (!rows.length) continue
    buckets.push({ label: 'Additional limit ' + ++extra, windows: rows })
    if (buckets.length === 8) break
  }
  return buckets
}

function connection(client) {
  if (!client?.online) return { status: 'offline' }
  if (client.signedIn === false) return { status: 'signedOut' }
}

// Invoke only from the read-only action path. Never log or persist account
// snapshots. Do not forward action fields as RPC parameters.
export async function readQuota(client, p, a) {
  const unavailable = { status: 'unavailable' }
  if (!p || a?.type !== 'readQuota') return unavailable
  if (p.demo) return { status: 'demo' }
  const id = Object.hasOwn(a, 'accountId') ? a.accountId : 'default'
  if (typeof id !== 'string' || !id) return unavailable
  try {
    if (client?.forAccount) client = client.forAccount(id)
    else if (id !== 'default') return unavailable
  } catch {
    return unavailable
  }
  if (client?.provider !== undefined && client.provider !== 'codex') return unavailable
  const blocked = connection(client)
  if (blocked) return blocked
  let timer
  try {
    const reply = await Promise.race([
      client.rpc('account/rateLimits/read'),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 8000)
      }),
    ])
    const buckets = quotaBuckets(reply)
    return (
      connection(client) ?? (buckets.length ? { status: 'ok', checkedAt: Date.now(), buckets } : unavailable)
    )
  } catch {
    // Older CLIs and some account types do not support this read. RPC errors
    // can include private account details.
    return connection(client) ?? unavailable
  } finally {
    clearTimeout(timer)
  }
}
