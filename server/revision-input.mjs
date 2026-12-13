import { pendingMoveNote, withMoveNote } from './move-note.mjs'

// Existing queues persist this prefix. Only an outstanding Send back can
// supply feedback. A later decision or delegated report takes its place.
const revisionPrefix = 'Your previous result needs changes. Address this feedback and verify your revision: '
export const revisionContinuation = (feedback) => revisionPrefix + feedback

export function revisionFeedback(t) {
  if (t?.planOnly || typeof t?.continuation !== 'string' || !t.continuation.startsWith(revisionPrefix)) return
  const feedback = t.continuation.slice(revisionPrefix.length)
  return feedback.trim() ? feedback : undefined
}

export function pendingRevision(p, t) {
  if (p.demo || !['queued', 'waiting', 'failed', 'interrupted'].includes(t?.status)) return
  return revisionFeedback(t)
}

export const resumeInstruction =
  'Continue work after the interruption. Inspect the previous attempt before repeating any change.'

export function assignmentInput(t) {
  const { text, chat } = assignmentPrompt(t)
  const note = t.moveNote?.worker === t.worker ? pendingMoveNote(t) : undefined
  return { text: withMoveNote(text, note), chat: withMoveNote(chat, note) }
}

function assignmentPrompt(t) {
  const feedback = revisionFeedback(t)
  if (!feedback) return { text: t.title, chat: t.continuation ? t.continuation + '\n' + t.title : t.title }
  const retry = ['interrupted', 'failed'].includes(t.attempts?.at(-1)?.status)
  const text = [
    'Assignment for reference\n' + t.title,
    ...(retry ? [resumeInstruction] : []),
    'The user has now reviewed the result and requested changes. Apply the feedback below and verify your revision. Keep the file scope and all other unchanged constraints.',
    feedback,
  ].join('\n\n')
  return { text, chat: text }
}
