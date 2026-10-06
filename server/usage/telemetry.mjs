import { addBreakdown, codexTokenUsageBreakdown } from './t3code/codex.mjs'

const count = (n) => Number.isSafeInteger(n) && n >= 0
const identifier = (id) => typeof id === 'string' && !!id.trim()

// The caller matches the packet to a confirmed Relay turn and marks only a
// newly created thread's first turn fresh. Save one watermark per worker so
// duplicate notifications are harmless across restarts. A changed watermark
// needs persistence even when the reading itself contributes no tokens.
export function recordTokens(meter, packet) {
  if (packet?.method !== 'thread/tokenUsage/updated') return false
  const { threadId, turnId, tokenUsage } = packet.params ?? {}
  if (!identifier(threadId) || !identifier(turnId)) return false
  const total = tokenUsage?.total?.totalTokens
  const last = tokenUsage?.last?.totalTokens
  if (!count(total)) return false

  const previous = meter.sample
  const sameThread = previous?.threadId === threadId
  const sameTurn = sameThread && previous.turnId === turnId
  const delta = sameThread ? total - previous.total : total
  const replay = sameTurn && previous.replay
  if (replay && replay.total === total && replay.last === last) return false

  const pending = meter.pending
  const pendingHere = sameThread && pending?.turnId === turnId
  if (last !== undefined && (!count(last) || last > total || (sameTurn && delta > 0 && last > delta))) {
    // An inconsistent packet cannot advance the trusted counter. Keep the
    // gap visible until a valid cumulative reading covers it in this turn.
    if (!sameThread || meter.partial || delta <= 0 || (pendingHere && total <= pending.total)) return false
    if (pending && !pendingHere) meter.partial = true
    meter.pending = { turnId, total }
    return true
  }
  if (pending && (!pendingHere || total >= pending.total)) {
    if (!pendingHere) meter.partial = true
    delete meter.pending
  }
  if (sameThread && total === previous.total) {
    if (sameTurn) return false
    // A retry may first repeat the old total. It establishes a baseline
    // for this turn without reporting any of the old turn's usage again.
    meter.sample = { threadId, turnId, total, opening: true, last, counted: false }
    // Equal totals can hide a changed input/output mix. Only the new
    // turn's own opening categories can establish its next delta.
    const opening = codexTokenUsageBreakdown(tokenUsage.total)
    if (opening) meter.sample.breakdown = opening
    return true
  }
  if (sameTurn && total < previous.total && !previous.opening) {
    // A reordered update and a mid-turn counter reset look alike. Never
    // rewind the watermark and charge the same tokens again.
    if (meter.partial) return false
    meter.partial = true
    return true
  }

  let amount
  if (!previous && meter.fresh) amount = total
  else if (sameTurn && delta > 0) amount = delta
  else {
    // A fork, import, missed turn or work in another client can contribute to
    // the thread total. At this boundary only the latest call is attributable.
    if (delta !== last || (previous && !sameThread)) meter.partial = true
    if (last !== undefined && (delta < 0 || last <= delta)) amount = last
  }

  const sample = { threadId, turnId, total, counted: sameTurn && previous.counted }
  // If a counter reset follows an opening replay, a delayed duplicate of
  // that old reading cannot be counted as growth from the new counter.
  if (sameTurn && previous.opening && delta < 0)
    sample.replay = { total: previous.total, last: previous.last }
  else if (replay && total < replay.total) sample.replay = replay
  const current = codexTokenUsageBreakdown(tokenUsage.total)
  if (current) sample.breakdown = current
  meter.sample = sample
  const used = meter.tokens ?? 0
  if (amount === undefined || !count(used + amount)) {
    meter.partial = true
    return true
  }
  addBreakdown(
    meter,
    amount,
    current,
    sameTurn && delta > 0 ? previous.breakdown : undefined,
    codexTokenUsageBreakdown(tokenUsage.last),
    !previous && meter.fresh,
  )
  meter.tokens = used + amount
  if (!sample.counted) meter.reportedTurns = (meter.reportedTurns ?? 0) + 1
  sample.counted = true
  return true
}

export function tokenSummary(meter, starts = 0, interrupted = false) {
  return {
    tokens: meter?.tokens,
    ...(meter?.breakdown && { breakdown: meter.breakdown }),
    partial:
      !!meter?.partial ||
      !!meter?.pending ||
      !!meter?.timePartial ||
      (starts > 0 && interrupted) ||
      (meter?.reportedTurns ?? 0) < starts,
  }
}
