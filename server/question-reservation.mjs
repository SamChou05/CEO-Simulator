import { heldByStop } from './stop.mjs'

// A failed bind and a thread/closed event can both arrive while the sender
// is stopping. Only a pre-dispatch reservation can be released. A submitted
// turn can still be missing its ID after a lost acknowledgement.
export function releaseStoppedQuestion(c, p, w) {
  const run = w.run
  if (!run?.reservingQuestion) return false
  const question = p.messages.find((m) => m.id === run.delivery && m.attempt === run.key)
  if (!question || (!question.dismissed && !heldByStop(p, question))) return false
  c.deferStart(p, w, undefined, [question])
  return true
}
