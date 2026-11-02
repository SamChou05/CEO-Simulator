import { completedAttempt, identifier, timestamp } from '../../attempt-evidence.mjs'

// A user may share a literal excerpt of an accepted Codex answer with a
// fresh Claude worker. Shared between receipt presentation and dispatch.
export function reviewedSource(p, issueId, attemptId) {
  if (!identifier(issueId) || !identifier(attemptId)) return
  const matches = p.issues.filter((i) => i.id === issueId)
  const issue = matches[0]
  if (
    matches.length !== 1 ||
    issue.kind !== 'review' ||
    issue.closed !== 'Accept result' ||
    issue.acceptance?.attempt !== attemptId ||
    !timestamp(issue.acceptance.at) ||
    typeof issue.result !== 'string' ||
    !issue.result.trim() ||
    issue.result.trim() === 'Turn completed.'
  )
    return
  const last = p.tasks.find((task) => task.id === issue.task)?.attempts?.at(-1)
  const match = completedAttempt(p, {
    task: issue.task,
    worker: issue.worker,
    attempt: attemptId,
    turn: last?.turn,
  })
  if (
    !match ||
    match.attempt !== last ||
    (match.worker.provider ?? 'codex') !== 'codex' ||
    (last.provider ?? 'codex') !== 'codex' ||
    match.task.status !== 'completed' ||
    match.task.worker !== issue.worker ||
    match.task.planOnly ||
    match.task.proposal ||
    match.task.result !== issue.result ||
    (issue.turn != null && issue.turn !== last.turn) ||
    last.endedAt > issue.acceptance.at
  )
    return
  return match
}

export function freshTextWorker(p, w) {
  return (
    w.provider === 'claude' &&
    !w.archived &&
    !w.run &&
    !w.codex &&
    Array.isArray(w.chat) &&
    !w.chat.length &&
    !p.tasks.some((task) => task.worker === w.id)
  )
}
