import type { Issue } from './types'

// A reassignment or edit can close this Inbox item too. Only trust
// saved labels and types for the exact ordered list in a decision.
export function cancellationRecord(issue: Issue) {
  const raw = issue.cancelledPrerequisites
  const ids =
    Array.isArray(raw) &&
    raw.every((id) => typeof id === 'string' && id.trim()) &&
    new Set(raw).size === raw.length
      ? raw
      : []
  const saved = issue.cancellationReceipt
  const skipped = issue.closed === 'Skip cancelled prerequisites'
  const receipt =
    issue.kind === 'dependency' &&
    (skipped || issue.closed === 'Cancel task') &&
    ids.length > 0 &&
    saved &&
    !!issue.task &&
    saved.task === issue.task &&
    typeof saved.title === 'string' &&
    saved.title.trim() &&
    Number.isFinite(saved.at) &&
    Number.isFinite(new Date(saved.at).getTime()) &&
    Array.isArray(saved.entries) &&
    saved.entries.length === ids.length &&
    saved.entries.every(
      (row, index) =>
        row?.id === ids[index] &&
        typeof row.title === 'string' &&
        row.title.trim() &&
        typeof row.code === 'boolean',
    )
      ? saved
      : undefined

  return { ids, receipt, skipped }
}

// A resolved cancellation may be months older than the current task.
// Only match fields the receipt can actually display.
export function cancellationMatch(issue: Issue, query: string, record = cancellationRecord(issue)) {
  if (!issue.closed || issue.kind !== 'dependency') return
  const phrase = query.trim().toLowerCase()
  if (!phrase) return
  const { ids, receipt } = record
  const matches = (value: string) => value.toLowerCase().includes(phrase)
  if (receipt && matches(receipt.title)) return 'Recorded assignment · ' + receipt.title
  for (const [index, id] of ids.entries()) {
    if (matches(id)) return 'Recorded prerequisite ID · ' + id
    const entry = receipt?.entries[index]
    if (!entry) continue
    const requirement = entry.code ? 'Require code' : 'Result only'
    if (matches(entry.title) || matches(requirement)) return requirement + ' · ' + entry.title
  }
  if (!receipt && issue.reason && matches(issue.reason)) return 'Match in original notice'
}
