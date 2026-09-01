import { label, type Detail } from './model'
import { fingerprint, signals, type ReviewMark } from './watch'

// The API's truncation flag covers both clipped prose and missing rows. We
// cannot tell which occurred, so retain only the exact head on partial reads.
export function reviewMark(item: Detail, at: Date): ReviewMark | undefined {
  if (item.kind !== 'pr') return
  const seen = signals(item)
  if (!seen.oid) return
  const mark: ReviewMark = { oid: seen.oid, at: at.getTime() }
  if (item.truncated !== false) return mark
  if (seen.checksHash && seen.checksState) {
    mark.checks = seen.checksHash
    mark.checksState = seen.checksState
    if (seen.checkRunsHash) mark.checkRunsHash = seen.checkRunsHash
  }
  if (seen.reviewsHash && item.reviews && item.reviews.length <= 8) {
    mark.reviews = fingerprint([[seen.reviewDecision, seen.reviewsHash]])
    // No review IDs are available. Compare submission times as a multiset,
    // so dismissal, author changes and edits do not look like new submissions.
    const times = item.reviews
      .filter((r) => r.state !== 'PENDING')
      .map((r) => Date.parse(r.submittedAt || ''))
    if (times.every(Number.isFinite))
      mark.submissions = times.map((time) => fingerprint([[String(time)]])).sort()
  }
  return mark
}

export function sinceReview(before: ReviewMark, now: ReviewMark) {
  const lines: string[] = []
  if (before.oid !== now.oid) {
    const size = before.oid.slice(0, 8) === now.oid.slice(0, 8) ? 40 : 8
    lines.push(`Head changed · ${before.oid.slice(0, size)} → ${now.oid.slice(0, size)}`)
  }
  if (before.checksState && now.checksState) {
    if (before.checksState !== now.checksState)
      lines.push(`Checks changed · ${label(before.checksState)} → ${label(now.checksState)}`)
    else if (before.checks !== now.checks) lines.push('Checks changed · ' + label(now.checksState))
    else if (before.checkRunsHash && now.checkRunsHash && before.checkRunsHash !== now.checkRunsHash)
      lines.push('Check runs changed · ' + label(now.checksState))
  }
  if (before.reviews && now.reviews && before.reviews !== now.reviews) {
    const pending = now.submissions?.slice() ?? []
    for (const old of before.submissions ?? []) {
      const index = pending.indexOf(old)
      if (index >= 0) pending.splice(index, 1)
    }
    lines.push(
      before.submissions && pending.length
        ? pending.length + (pending.length === 1 ? ' new review' : ' new reviews')
        : 'Review summaries changed',
    )
  }
  return lines
}
