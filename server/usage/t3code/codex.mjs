// Adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. See LICENSE and NOTICE.md.
const count = (n) => Number.isSafeInteger(n) && n >= 0

// Never infer a zero for an absent counter. Cache and reasoning are subsets.
function valid(usage, amount) {
  return (
    usage &&
    count(usage.inputTokens) &&
    count(usage.outputTokens) &&
    usage.inputTokens + usage.outputTokens === amount &&
    count(usage.cachedInputTokens) &&
    usage.cachedInputTokens <= usage.inputTokens &&
    count(usage.reasoningTokens) &&
    usage.reasoningTokens <= usage.outputTokens
  )
}

export function codexTokenUsageBreakdown(usage) {
  if (!count(usage?.totalTokens)) return
  const detail = {
    inputTokens: usage.inputTokens,
    cachedInputTokens: usage.cachedInputTokens,
    outputTokens: usage.outputTokens,
    reasoningTokens: usage.reasoningOutputTokens,
  }
  if (valid(detail, usage.totalTokens)) return detail
}

// total is thread-wide. last covers the newest model response.
function codexTurnTokenUsageDelta(previous, current, last) {
  if (
    !previous ||
    !current ||
    current.inputTokens < previous.inputTokens ||
    current.cachedInputTokens < previous.cachedInputTokens ||
    current.outputTokens < previous.outputTokens ||
    current.reasoningTokens < previous.reasoningTokens
  ) {
    return last
  }
  return {
    inputTokens: current.inputTokens - previous.inputTokens,
    cachedInputTokens: current.cachedInputTokens - previous.cachedInputTokens,
    outputTokens: current.outputTokens - previous.outputTokens,
    reasoningTokens: current.reasoningTokens - previous.reasoningTokens,
  }
}

// Only called after Relay has accepted the increment. An imported thread can
// include another client's work, so use only last at a non-fresh turn boundary.
export function addBreakdown(meter, amount, current, previous, last, fresh) {
  // Prefer a directly measured response when it covers the whole increment.
  // Use cumulative differences to cover a gap inside the same turn.
  const delta = valid(last, amount)
    ? last
    : fresh
      ? current
      : codexTurnTokenUsageDelta(previous, current, last)
  if (!valid(delta, amount)) return
  const prior = meter.breakdown
  meter.breakdown = {
    inputTokens: (prior?.inputTokens ?? 0) + delta.inputTokens,
    cachedInputTokens: (prior?.cachedInputTokens ?? 0) + delta.cachedInputTokens,
    outputTokens: (prior?.outputTokens ?? 0) + delta.outputTokens,
    reasoningTokens: (prior?.reasoningTokens ?? 0) + delta.reasoningTokens,
  }
}
