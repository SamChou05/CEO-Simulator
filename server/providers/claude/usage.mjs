// Adapted from T3 Code, Copyright (c) 2026 T3 Tools Inc. See NOTICE.md.
const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null)

// One completed, tool-free Claude turn. Keep the CLI fields separate from
// inclusive counts: cache reads and writes are additional input on Claude.
export function claudeUsage(usage, rootModels) {
  const raw = {
    inputTokens: count(usage?.input_tokens),
    outputTokens: count(usage?.output_tokens),
    cacheReadInputTokens: count(usage?.cache_read_input_tokens),
    cacheCreationInputTokens: count(usage?.cache_creation_input_tokens),
  }
  const known = Object.values(raw).some((n) => n !== null)
  const { inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens } = raw
  const totalInput =
    inputTokens !== null && cacheReadInputTokens !== null && cacheCreationInputTokens !== null
      ? count(inputTokens + cacheReadInputTokens + cacheCreationInputTokens)
      : null
  const thinking = count(usage?.output_tokens_details?.thinking_tokens)
  return {
    usage: known ? raw : null,
    turnUsage: {
      models: [...rootModels],
      usageStatus: !known
        ? 'unavailable'
        : totalInput !== null && outputTokens !== null
          ? 'complete'
          : 'partial',
      inputTokens: totalInput,
      outputTokens,
      reasoningTokens: thinking !== null && outputTokens !== null ? Math.min(thinking, outputTokens) : null,
    },
  }
}
