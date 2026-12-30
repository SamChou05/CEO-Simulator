// Conflict needs two distinct passages. A quote nested inside the same
// occurrence of another quote (e.g. "approved" in "not approved") is only
// one passage. Allow separate occurrences within a single record.
export function separatePassages(citations, scoped, fields) {
  if (citations.length < 2) return false
  const id = citations[0].id
  if (citations.some((citation) => citation.id !== id)) return true
  const item = scoped.get(id)
  // NUL cannot occur in validated text, so a quote never spans fields.
  const source = fields.map((field) => item[field]).join('\0')
  let earliestEnd = Infinity
  let latestStart = -1
  for (const { quote } of citations) {
    // Match the exact quote, but let neighboring passages share whitespace.
    const firstEnd = source.indexOf(quote) + quote.trimEnd().length
    const lastStart = source.lastIndexOf(quote) + (quote.length - quote.trimStart().length)
    if (lastStart >= earliestEnd || firstEnd <= latestStart) return true
    earliestEnd = Math.min(earliestEnd, firstEnd)
    latestStart = Math.max(latestStart, lastStart)
  }
  return false
}
