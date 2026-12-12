import { visitTime } from '../attention/signals.mjs'

/** @typedef {{at: number, seen?: ReadonlySet<string>}} Review */

// Legacy numeric markers were exclusive. We cannot infer which records
// were present when they were set, so preserve that cutoff until the next mark.
/** @param {string} text @param {number} now @returns {Review} */
export function readReview(text, now) {
  if (!text.startsWith('{')) return { at: visitTime(text, now) }
  try {
    const { v, at, seen } = JSON.parse(text)
    if (
      v === 2 &&
      Number.isSafeInteger(at) &&
      at > 0 &&
      at <= now &&
      Array.isArray(seen) &&
      seen.every((key) => typeof key === 'string')
    )
      return { at, seen: new Set(seen) }
  } catch {
    // Damaged local storage should leave all available history visible.
  }
  return { at: 0 }
}

// Only the newest millisecond needs identities. Merge successive reviews at
// that instant even if an older row has dropped out of the retained history.
/** @param {Review} current @param {import('./summary.mjs').RecapRow[]} changes @param {number} now */
export function nextReview(current, changes, now) {
  let at = current.at
  const seen = new Set(current.seen)
  for (const row of changes) {
    if (!row.at || row.at < at || row.at > now) continue
    if (row.at > at) {
      at = row.at
      seen.clear()
    }
    seen.add(row.key)
  }
  if (at === current.at && seen.size === (current.seen?.size ?? 0)) return
  return { v: 2, at, seen: [...seen].sort() }
}
