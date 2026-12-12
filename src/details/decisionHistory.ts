import type { Note } from '../types'

export const validRevision = (value?: number): value is number =>
  value !== undefined && Number.isSafeInteger(value) && value > 0

// The receipt records versions, never a mutable copy of the brief. A
// withdrawn version has no active text, even if the prior text remains.
export function textAt(note: Note | undefined, revision?: number) {
  if (!note || !validRevision(revision)) return
  const latest = note.revision === undefined ? 1 : note.revision
  if (!validRevision(latest) || revision > latest) return
  if (note.history !== undefined && !Array.isArray(note.history)) return
  const rows = note.history?.filter((row) => row?.revision === revision) ?? []
  if (latest === revision && !note.withdrawn && !rows.length && typeof note.text === 'string')
    return note.text
  if (revision < latest && rows.length === 1 && typeof rows[0].text === 'string') return rows[0].text
}

export function decisionById(notes: Note[], id: string) {
  if (!Array.isArray(notes)) return
  const matches = notes.filter((n) => n?.id === id)
  return matches.length === 1 && matches[0].decision === true ? matches[0] : undefined
}
