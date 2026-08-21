import { assignmentVersion } from './assignment-version.mjs'
import { requestDigest } from './request-digest.mjs'

// Bind the answer to the question, assignment and recipient displayed in
// the Inbox. Ignore live output, progress, queue moves and unrelated work.
export function answerVersion(p, i) {
  if (!i || i.kind !== 'question' || i.closed) return
  const w = p.workers.find((row) => row.id === i.worker)
  const t = i.task && p.tasks.find((row) => row.id === i.task)
  return requestDigest([
    p.id,
    p.cwd,
    p.branch,
    i.id,
    i.at,
    i.title,
    i.reason,
    i.recommendation,
    i.method,
    i.request,
    i.op,
    i.message,
    i.worker,
    w?.name,
    w?.role,
    w?.lead,
    w?.archived,
    w?.codex,
    w?.cwd,
    w?.branch,
    w?.profileRevision,
    w?.run?.key,
    w?.run?.turn,
    i.task,
    t?.status,
    t?.attempts?.at(-1)?.id,
    t && assignmentVersion(t),
  ])
}
