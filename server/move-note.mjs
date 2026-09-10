// Only text the developer explicitly adds to a reassignment belongs here.
// Keep this module safe to import in the browser for the exact preview.
const parts = [
  ['completed', 'Completed steps'],
  ['remaining', 'Remaining work'],
  ['caution', 'Possible side effects'],
]

/** @param {{completed?:string, remaining?:string, caution?:string}} note */
export function formatMoveNote(note) {
  return [
    'Continuation note from the developer',
    ...parts.flatMap(([field, label]) => (note[field]?.trim() ? [label + '\n' + note[field].trim()] : [])),
  ].join('\n\n')
}

export function withMoveNote(text, note) {
  return note ? text + '\n\n' + formatMoveNote(note) : text
}

export function moveNoteAttempt(p, task) {
  const prior = task?.attempts?.at(-1)
  if (
    p.demo ||
    !task ||
    task.planOnly ||
    !['interrupted', 'failed'].includes(task.status) ||
    typeof prior?.id !== 'string' ||
    !prior.id ||
    !['interrupted', 'failed'].includes(prior.status) ||
    prior.worker !== task.worker ||
    task.attempts.filter((a) => a.id === prior.id).length !== 1 ||
    p.workers.some((w) => w.run?.task === task.id)
  )
    return
  return prior.id
}

export function reviewedMoveNote(p, task, action) {
  const note = action.moveNote
  if (note === undefined) return
  const attempt = moveNoteAttempt(p, task)
  if (
    !attempt ||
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

  const allowed = new Set(['attempt', ...parts.map(([key]) => key)])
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
  if (!Object.keys(fields).length) throw new Error('Add text or remove the empty continuation note.')
  return { attempt, worker: action.worker, ...fields }
}
