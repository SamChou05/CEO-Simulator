// Each successful delivery commits one more recipient in the reviewed order.
// An arbitrary count or two ID arrays do not identify who received the answer.
export function deliveryReport(value, ids) {
  if (!value || !Array.isArray(ids) || ids.length < 2 || ids.length > 25 || new Set(ids).size !== ids.length)
    return
  const { resolved, remaining, error } = value
  if (
    !Array.isArray(resolved) ||
    !Array.isArray(remaining) ||
    (error !== undefined && typeof error !== 'string') ||
    resolved.length + remaining.length !== ids.length ||
    !ids.every(
      (id, i) =>
        typeof id === 'string' &&
        id &&
        id === (i < resolved.length ? resolved[i] : remaining[i - resolved.length]),
    )
  )
    return
  return { resolved, remaining, error }
}
