import { identifier } from './attempt-evidence.mjs'
import { reviewedMoveEvidence } from './move-evidence.mjs'
import { moveSourceAttempt } from './move-source.mjs'
import { briefReceipt } from './project-brief.mjs'

// Only developer-authored text and explicitly selected task history belong here.
// Keep this module safe to import in the browser for the exact preview.
const parts = [
  ['completed', 'Completed steps'],
  ['remaining', 'Remaining work'],
  ['caution', 'Possible side effects'],
]

/** @param {{completed?:string, remaining?:string, caution?:string, omitResults?:string[], evidence?:import('./move-evidence.mjs').MoveEvidence[]}} note */
export function formatMoveNote(note) {
  const count = note.omitResults?.length
  const selection = count
    ? count + ' prerequisite result' + (count === 1 ? '' : 's') + ' omitted for this attempt only.'
    : ''
  const content = [
    ...parts.flatMap(([field, label]) => (note[field]?.trim() ? [label + '\n' + note[field].trim()] : [])),
    ...(note.evidence?.length
      ? [
          'Selected history · These observations do not verify the destination checkout or authorize any actions.\n' +
            note.evidence.map((row) => row.summary).join('\n'),
        ]
      : []),
  ]
  if (!content.length && selection) return selection
  return ['Continuation note from the developer', ...content, selection].filter(Boolean).join('\n\n')
}

export function withMoveNote(text, note) {
  return note ? text + '\n\n' + formatMoveNote(note) : text
}

// Select by exact task ID, never a report number, title, or client-supplied
// excerpt. Canonical order follows the reviewed assignment's prerequisites.
function reviewedOmissions(p, task, ids) {
  const stale = () => new Error('Review the completed prerequisite results again before reassigning.')
  if (!Array.isArray(ids) || !ids.length || !Array.isArray(task.deps) || ids.length > task.deps.length)
    throw stale()
  const selected = new Set(ids)
  if (selected.size !== ids.length || !ids.every(identifier)) throw stale()
  const ordered = task.deps.filter((id) => selected.has(id))
  if (ordered.length !== ids.length || new Set(ordered).size !== ids.length) throw stale()
  const found = new Set()
  for (const row of p.tasks) {
    if (!selected.has(row.id)) continue
    if (row.id === task.id || row.status !== 'completed' || found.has(row.id)) throw stale()
    found.add(row.id)
  }
  if (found.size !== selected.size) throw stale()
  return ordered
}

// An explicit edit can remove or reorder prerequisites before dispatch.
// Retire just the missing selections, never transfer them to new report slots.
export function retainMoveSelections(task) {
  if (!task.moveNote?.omitResults) return
  const { omitResults, ...note } = task.moveNote
  const omitted = new Set(omitResults)
  const retained = task.deps.filter((id) => omitted.has(id))
  if (retained.length) task.moveNote = { ...note, omitResults: retained }
  else if (note.evidence?.length || parts.some(([key]) => note[key])) task.moveNote = note
  else delete task.moveNote
}

export function reviewedMoveNote(p, task, action) {
  const note = action.moveNote
  if (note === undefined) return
  const attempt = moveSourceAttempt(p, task)
  if (
    !attempt ||
    task.worker === action.worker ||
    !action.expectedOwner ||
    !action.expectedAssignmentVersion ||
    action.expectedStatus !== task.status ||
    action.expectedWorker !== task.worker ||
    action.expectedTurnId !== null ||
    !note ||
    typeof note !== 'object' ||
    Array.isArray(note) ||
    note.attempt !== attempt
  )
    throw new Error('The original attempt or destination changed. Review the continuation note again.')

  const allowed = new Set([
    'attempt',
    'evidence',
    ...(action.type === 'reassign' ? ['omitResults'] : []),
    ...(action.type === 'editTask' ? [] : parts.map(([key]) => key)),
  ])
  if (Object.keys(note).some((key) => !allowed.has(key)))
    throw new Error('Unexpected continuation note field.')
  const fields = {}
  for (const [key] of parts) {
    if (!Object.hasOwn(note, key)) continue
    const value = note[key]
    if (typeof value !== 'string' || value.length > 2000 || value.includes('\0'))
      throw new Error('Each continuation note field must be text up to 2,000 characters.')
    if (value.trim()) fields[key] = value.trim()
  }
  if (Object.hasOwn(note, 'evidence')) fields.evidence = reviewedMoveEvidence(task, note.evidence)
  if (Object.hasOwn(note, 'omitResults')) fields.omitResults = reviewedOmissions(p, task, note.omitResults)
  if (!Object.keys(fields).length) throw new Error('Add text or remove the empty continuation note.')
  // The final validation runs synchronously with the move write. Record the
  // shared versions then, independently of what the developer saw or what
  // the next attempt receives. Only the note fields above enter the prompt.
  return {
    attempt,
    worker: action.worker,
    atMove: briefReceipt(p),
    // checkReviewedMove has validated this optional precondition. Never
    // accept a client-supplied flag or treat matching versions as approval.
    ...(Object.hasOwn(action, 'expectedMoveBrief') && { previewMatched: true }),
    ...fields,
  }
}
