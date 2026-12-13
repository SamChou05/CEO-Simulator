import { identifier } from './attempt-evidence.mjs'
import { validDeferredSelection } from './deferred-messages.mjs'
import { previewDeferred } from './deferred-context.mjs'
import { reviewedMoveEvidence } from './move-evidence.mjs'
import { moveSourceAttempt } from './move-source.mjs'
import { briefReceipt } from './project-brief.mjs'

// Keep this module safe to import in the browser for the exact preview.
// Delivery preferences are local, separate from developer text and history.
const parts = [
  ['completed', 'Completed steps'],
  ['remaining', 'Remaining work'],
  ['caution', 'Possible side effects'],
]

/** @param {{completed?:string, remaining?:string, caution?:string, omitResults?:string[], evidence?:import('./move-evidence.mjs').MoveEvidence[], skipDeferred?:boolean, onlyDeferred?:string[], holdForBrief?:boolean}} note */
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
  // A delivery preference alone has no prompt or chat representation.
  if (
    !content.length &&
    (selection ||
      note.skipDeferred === true ||
      Object.hasOwn(note, 'onlyDeferred') ||
      note.holdForBrief === true)
  )
    return selection
  return ['Continuation note from the developer', ...content, selection].filter(Boolean).join('\n\n')
}

export function withMoveNote(text, note) {
  const body = note && formatMoveNote(note)
  return body ? text + '\n\n' + body : text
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

// Match a subsequence of the same unique, ordered rows the developer can
// preview. A new arrival is fine, but no selected row may be missing at save.
function reviewedDeferred(p, task, to, ids) {
  if (!validDeferredSelection(ids))
    throw new Error('Select 1 to 8 queued messages or choose a different delivery option.')
  const selected = []
  for (const { id } of previewDeferred(p, to, task) ?? []) {
    if (id === ids[selected.length]) selected.push(id)
  }
  if (selected.length !== ids.length)
    throw new Error('Review the current queued messages and select them again in delivery order.')
  return selected
}

// Keep the reviewed IDs on the queued task even if a same-owner edit removes
// a prerequisite temporarily. Only the effective selection goes on the wire
// and into the receiving attempt, in current prerequisite order.
/**
 * @param {Pick<import('../src/types').Task, 'moveNote' | 'deps'>} task
 * @returns {import('../src/types').MoveNote | undefined}
 */
export function pendingMoveNote(task) {
  const pending = task.moveNote
  if (!pending?.omitResults) return pending
  const { omitResults, ...note } = pending
  const omitted = new Set(omitResults)
  const retained = task.deps.filter((id) => omitted.has(id))
  if (retained.length) return { ...note, omitResults: retained }
  if (
    note.skipDeferred === true ||
    Object.hasOwn(note, 'onlyDeferred') ||
    note.holdForBrief === true ||
    note.evidence?.length ||
    parts.some(([key]) => note[key])
  )
    return note
}

// Call only after moveSourceAttempt has established the current source.
export function canLeaveQueued(task) {
  return (
    !task.attempts.at(-1).planning &&
    !task.handoff &&
    !['handoff', 'result', 'check'].includes(task.evidence?.kind)
  )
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
    ...(action.type === 'reassign' ? ['omitResults', 'skipDeferred', 'onlyDeferred', 'holdForBrief'] : []),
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
  const skip = Object.hasOwn(note, 'skipDeferred')
  const select = Object.hasOwn(note, 'onlyDeferred')
  if (skip && select) throw new Error('Choose only one delivery option for queued messages.')
  if ((skip || select) && !canLeaveQueued(task))
    throw new Error('Only ordinary assignments can leave queued messages for later.')
  if (skip) {
    if (note.skipDeferred !== true) throw new Error('Set skipDeferred to true or omit it.')
    fields.skipDeferred = true
  }
  if (select) fields.onlyDeferred = reviewedDeferred(p, task, action.worker, note.onlyDeferred)
  if (Object.hasOwn(note, 'holdForBrief')) {
    if (note.holdForBrief !== true) throw new Error('Set holdForBrief to true or omit it.')
    // checkReviewedMove checks the exact receipt again after asynchronous preparation.
    if (!Object.hasOwn(action, 'expectedMoveBrief') || !action.expectedMoveBrief)
      throw new Error('Review the shared brief and decisions before choosing to pause on changes.')
    fields.holdForBrief = true
  }
  if (!Object.keys(fields).length) throw new Error('Add text or remove the empty continuation note.')
  // The final validation runs synchronously with the move write. Record the
  // shared versions then, independently of what the developer saw or what
  // the next attempt receives. Delivery choices stay local to Relay.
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
