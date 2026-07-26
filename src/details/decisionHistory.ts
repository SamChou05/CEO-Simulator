import type { Note } from '../types'

export const validRevision = (value?: number): value is number =>
  value !== undefined && Number.isSafeInteger(value) && value > 0

// The receipt records versions, never a mutable copy of the brief. A
// withdrawn version has no active text, even if the prior text remains.
export function textAt(note: Note | undefined, revision?: number) {
  if (!note || !validRevision(revision)) return
  const latest = note.revision === undefined ? 1 : note.revision
  if (!validRevision(latest) || revision > latest) return
  if (latest === revision) return note.withdrawn ? undefined : note.text
  const rows = note.history?.filter((row) => row.revision === revision)
  if (rows?.length === 1) return rows[0].text
}

export function decisionById(notes: Note[], id: string) {
  const matches = notes.filter((n) => n.id === id)
  return matches.length === 1 && matches[0].decision === true ? matches[0] : undefined
}
