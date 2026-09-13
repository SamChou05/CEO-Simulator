import { reviewedMoveEvidence } from './move-evidence.mjs'
import { moveSourceAttempt } from './move-source.mjs'

// Only developer-authored text and explicitly selected task history belong here.
// Keep this module safe to import in the browser for the exact preview.
const parts = [
  ['completed', 'Completed steps'],
  ['remaining', 'Remaining work'],
  ['caution', 'Possible side effects'],
]

/** @param {{completed?:string, remaining?:string, caution?:string, evidence?:import('./move-evidence.mjs').MoveEvidence[]}} note */
export function formatMoveNote(note) {
  return [
    'Continuation note from the developer',
    ...parts.flatMap(([field, label]) => (note[field]?.trim() ? [label + '\n' + note[field].trim()] : [])),
    ...(note.evidence?.length
      ? [
          'Selected history · These observations do not verify the destination checkout or authorize any actions.\n' +
            note.evidence.map((row) => row.summary).join('\n'),
        ]
      : []),
  ].join('\n\n')
}

export function withMoveNote(text, note) {
  return note ? text + '\n\n' + formatMoveNote(note) : text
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
  if (!Object.keys(fields).length) throw new Error('Add text or remove the empty continuation note.')
  return { attempt, worker: action.worker, ...fields }
}
