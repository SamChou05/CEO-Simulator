import type { Worker } from './types'
import './worker-goal-match.css'

// Search the standing goal only. Runs and attempts retain their own historical
// snapshots even when the saved goal is cleared.
export function matchWorkerGoal(worker: Worker, terms: string[], fields: string) {
  const saved = worker.goal?.text
  if (typeof saved !== 'string' || !saved || !terms[0]) return
  const missing = terms.filter((word) => !fields.includes(word))
  const text = saved.trim().replace(/\s+/g, ' ')
  const folded = text.toLowerCase()
  if (!missing.every((word) => folded.includes(word))) return

  // Prefer the whole missing phrase, or its most specific term if scattered.
  const phrase = (missing.length ? missing : terms).join(' ')
  const focus = folded.includes(phrase)
    ? phrase
    : missing.reduce((best, word) => (word.length > best.length ? word : best), '')
  if (!focus) return
  return matchExcerpt(text, focus, 'Goal')
}

export function matchExcerpt(source: string, focus: string, field: string) {
  const text = source.trim().replace(/\s+/g, ' ')
  const start = text.toLowerCase().indexOf(focus)
  if (start < 0) return

  // Folded offsets can differ from the original (e.g. İ). Count the original
  // characters so clipping either side of a match also keeps emoji intact.
  const chars = [...text]
  let offset = 0,
    first = 0,
    last = 0
  for (const char of chars) {
    if (offset >= start + focus.length) break
    offset += char.toLowerCase().length
    if (offset <= start) first++
    last++
  }
  const left = Math.max(0, first - 12)
  const right = Math.min(chars.length, first + 64)
  const prefix = chars.slice(left, first).join('')
  const before = left ? '…' + prefix.replace(/^\S*\s?/, '') : prefix
  const hit = chars.slice(first, Math.min(last, right)).join('')
  const suffix = chars.slice(last, right).join('')
  const after = right < chars.length ? suffix.replace(/\s+\S*$/, '') + '…' : suffix
  return { field, before, hit, after, label: field + ' · ' + before + hit + after }
}

export function WorkerGoalMatch({
  match,
  inThread,
}: {
  match: NonNullable<ReturnType<typeof matchWorkerGoal>>
  inThread?: boolean
}) {
  return (
    <small className="worker-goal-match" title={match.label} aria-hidden={inThread}>
      {match.field} · {match.before}
      <mark>{match.hit}</mark>
      {match.after}
    </small>
  )
}
