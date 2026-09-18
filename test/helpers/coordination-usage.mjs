const fields = ['input', 'cachedInput', 'output', 'reasoningOutput', 'total']
const count = (n) => Number.isSafeInteger(n) && n >= 0
const id = (value) => typeof value === 'string' && !!value.trim()
const zero = () => Object.fromEntries(fields.map((key) => [key, 0]))

function read(sample) {
  const result = Object.fromEntries(fields.map((key) => [key, sample?.[key + 'Tokens']]))
  const { input, cachedInput, output, reasoningOutput, total } = result
  if (
    Object.values(result).every(count) &&
    cachedInput <= input &&
    reasoningOutput <= output &&
    input + output === total
  )
    return result
}

function add(sum, part) {
  for (const field of fields) sum[field] += part[field]
  return Object.values(sum).every(count)
}

// CodexPool qualifies non-default thread IDs. Also accept an accountId on
// native packets, so a capture at both boundaries still counts only once.
function identity({ accountId, params, method }) {
  let threadId = params?.threadId
  const turnId = method === 'thread/tokenUsage/updated' ? params?.turnId : params?.turn?.id
  if (!id(threadId) || !id(turnId)) return
  if (threadId.startsWith('acct:')) {
    const match = /^acct:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/.exec(threadId)
    if (!match || match[1] === 'default' || (accountId !== undefined && accountId !== match[1])) return
    accountId = match[1]
    threadId = Buffer.from(match[2], 'base64url').toString()
    if (!id(threadId) || Buffer.from(threadId).toString('base64url') !== match[2]) return
  }
  if (accountId === undefined) accountId = 'default'
  if (typeof accountId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(accountId))
    return { accountId, threadId, turnId }
}

// "last" is one model call, not the whole turn. Use the thread cumulative
// counters only to prove each increment and reject gaps, never as a charge.
function measure(row, watermarks) {
  const key = JSON.stringify([row.accountId, row.threadId])
  const sum = zero()
  const seen = new Set()
  let reason
  for (const sample of row.samples) {
    const last = read(sample?.last)
    const total = read(sample?.total)
    if (!last || !total) {
      reason = 'invalid-usage'
      continue
    }
    if (last.input === 3 && last.output === 1 && !last.cachedInput && !last.reasoningOutput)
      reason = 'loopback-pattern'
    const signature = JSON.stringify([last, total])
    if (seen.has(signature)) continue
    seen.add(signature)
    const prior = watermarks.get(key)
    if (prior?.signature === signature) continue
    // An imported thread can already contain other work. Never infer a
    // complete first reading from a cumulative value larger than last.
    const before = prior?.total ?? zero()
    watermarks.set(key, { total, signature })
    if (!fields.every((k) => total[k] - before[k] === last[k])) reason = 'counter-gap'
    if (!add(sum, last)) reason = 'overflow'
  }
  if (!row.started || row.status !== 'completed') reason = 'incomplete-turn'
  if (!reason && !sum.total) reason = 'missing-usage'
  return reason ? { tokens: null, reason } : { tokens: sum }
}

// Divide all work, including helper calls and retries, by independently
// accepted outputs. Byte counts and provider counters have different units.
export function perVerified(completions, requests, inputBytes, toolBytes, tokens) {
  if (!count(completions) || !completions) return null
  return {
    requests: requests / completions,
    inputBytes: inputBytes / completions,
    toolBytes: toolBytes / completions,
    tokens: tokens ? Object.fromEntries(fields.map((key) => [key, tokens[key] / completions])) : null,
  }
}

// Pass chronological client 'event' packets for every participating thread,
// including helper, retry and wake turns. Use provenance 'scripted' for
// loopback trials. Only 'provider' admits readings. Unknown totals are null.
// cachedInput and reasoningOutput are subsets of input and output respectively.
export function coordinationUsage(events = [], { provenance = 'unknown' } = {}) {
  if (!['scripted', 'provider'].includes(provenance)) provenance = 'unknown'
  const rows = new Map()
  let invalidEvents = 0
  for (const packet of events) {
    const method = packet?.method
    if (!['turn/started', 'turn/completed', 'thread/tokenUsage/updated'].includes(method)) continue
    const ref = identity(packet)
    if (!ref) {
      invalidEvents++
      continue
    }
    const key = JSON.stringify(ref)
    const row = rows.get(key) ?? { ...ref, samples: [] }
    rows.set(key, row)
    if (method === 'turn/started') row.started = true
    else if (method === 'turn/completed') {
      const status = packet.params.turn.status
      row.status = row.status === undefined || row.status === status ? status : 'conflict'
    } else row.samples.push(packet.params.tokenUsage)
  }
  const watermarks = new Map()
  const sum = zero()
  const byTurn = []
  let reportedTurns = 0
  for (const row of rows.values()) {
    const { accountId, threadId, turnId } = row
    const reading =
      provenance === 'provider' ? measure(row, watermarks) : { tokens: null, reason: provenance }
    if (reading.tokens) {
      reportedTurns++
      add(sum, reading.tokens)
    }
    byTurn.push({ accountId, threadId, turnId, ...reading })
  }
  const turns = rows.size
  const complete =
    turns > 0 && invalidEvents === 0 && reportedTurns === turns && Object.values(sum).every(count)
  return { provenance, turns, reportedTurns, invalidEvents, complete, tokens: complete ? sum : null, byTurn }
}
