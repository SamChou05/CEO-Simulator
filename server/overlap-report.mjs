import { identifier } from './attempt-evidence.mjs'
import { canLeaveQueued } from './move-note.mjs'

// A pending note is consumed with the first submitted recipient attempt.
// A failed bind can leave a newer local attempt, so resolve the source by ID.
export function canOmitOverlap(p, i, t) {
  const note = t?.moveNote
  if (
    p.demo ||
    i?.kind !== 'overlap' ||
    i.closed ||
    !note ||
    t.status !== 'blocked' ||
    t.planOnly ||
    t.proposal ||
    i.task !== t.id ||
    i.worker !== t.worker ||
    note.worker !== t.worker ||
    ![t.id, t.worker, note.attempt, i.other].every(identifier) ||
    i.other === t.id ||
    !Array.isArray(t.attempts) ||
    !Array.isArray(t.deps) ||
    t.deps.includes(i.other) ||
    (note.omitResults !== undefined &&
      (!Array.isArray(note.omitResults) || note.omitResults.includes(i.other)))
  )
    return false

  const [source, duplicate] = t.attempts.filter((a) => a?.id === note.attempt)
  if (
    !source ||
    duplicate ||
    !identifier(source.worker) ||
    source.worker === t.worker ||
    source.planning ||
    !['failed', 'interrupted'].includes(source.status) ||
    !canLeaveQueued(t)
  )
    return false

  const recipients = p.workers.filter((w) => w.id === t.worker)
  const other = p.tasks.filter((row) => row.id === i.other)
  return (
    recipients.length === 1 &&
    !recipients[0].archived &&
    !p.workers.some((w) => w.run?.task === t.id) &&
    p.tasks.filter((row) => row.id === t.id).length === 1 &&
    other.length === 1 &&
    other[0].status !== 'cancelled'
  )
}
