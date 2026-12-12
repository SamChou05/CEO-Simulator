import { updateBrief } from './project-brief.mjs'
import { updateNote } from './project-notes.mjs'
import { writeQueue } from './queue-write.mjs'

// Active turns can request relay_team while a new turn prepares its prompt.
// Neither should see a brief, note or gate change before the receipt commits.
export function writeContext(c, p, a) {
  let recheck = false
  const result = writeQueue(c, p, a, (draft, log, onCommit) => {
    if (a.type === 'brief') {
      if (draft.briefHistory) draft.briefHistory = draft.briefHistory.slice()
      if (!updateBrief(draft, a)) return
      const { brief, briefRevision, briefUpdatedAt, briefHistory } = draft
      log(null, 'note', 'Updated project brief to v' + briefRevision)
      onCommit(() => Object.assign(p, { brief, briefRevision, briefUpdatedAt, briefHistory }))
      return
    }

    // updateNote may insert, remove or edit one row and append to its history.
    // Keep existing source links and references to all surviving notes intact.
    const current = a.id === undefined ? undefined : p.notes.find((n) => n.id === a.id)
    // Approving a suggestion changes both its finding and the decision.
    // Keep both rows private until the same strict save commits.
    const source = a.guidance?.source?.id
    const staged = new Map()
    draft.notes = p.notes.map((n) => {
      if (n !== current && n.id !== source) return n
      const next = { ...n, ...(n.history && { history: n.history.slice() }) }
      staged.set(n, next)
      return next
    })
    const { note, event, detail } = updateNote(draft, a)
    if (event) {
      log(null, 'note', event, note.id, detail)
      onCommit(() => {
        if (!current) p.notes.unshift(note)
        else if (a.type === 'deleteNote' && !note.decision) p.notes = draft.notes
        for (const [row, next] of staged) {
          for (const key of Object.keys(row)) if (!Object.hasOwn(next, key)) delete row[key]
          Object.assign(row, next)
        }
      })
    }
    if (note.decision && a.id) recheck = true
    return note.id
  })
  if (recheck) c.pump(p)
  return result
}
