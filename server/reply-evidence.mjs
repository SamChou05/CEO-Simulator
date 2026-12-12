import { createHash } from 'node:crypto'
import { replySourceTuple, resolveReplySource, taskEvidence } from './evidence.mjs'

const stale = 'The original reply changed or is unavailable. Reselect the excerpt or remove the reference.'

/**
 * Pass previous only for edits of the same stored assignment. Creation and
 * copying must always resolve the original reply against the current project.
 * @param {import('../src/types').Project} p
 * @param {unknown} value
 * @param {import('./evidence.mjs').TaskEvidence | null} [previous]
 */
export function verifyReply(p, value, previous) {
  const evidence = taskEvidence(value)
  if (evidence?.kind !== 'reply') return evidence
  const { source, text } = evidence
  if (p.id !== source.project) throw new Error(stale)

  // An unchanged snapshot can outlive its source thread.
  if (previous?.kind === 'reply' && previous.edited === false && previous.text === text && previous.source) {
    const saved = replySourceTuple(previous.source)
    if (replySourceTuple(source).every((part, index) => part === saved[index])) return evidence
  }

  const reply = resolveReplySource(p, evidence)
  if (
    !reply ||
    createHash('sha256').update(JSON.stringify(reply.text), 'utf8').digest('hex') !== source.digest
  )
    throw new Error(stale)
  return evidence
}
