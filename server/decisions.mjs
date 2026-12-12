// Only ordinary matching questions in the selected project can share an
// answer. In particular, never infer permission from a title or recommendation.
function eligible(project, issue, title) {
  if (
    !issue ||
    issue.closed ||
    issue.kind !== 'question' ||
    issue.title.trim() !== title ||
    issue.message != null ||
    issue.peerQuestion ||
    issue.questions != null ||
    issue.permissions != null ||
    (issue.method != null && issue.method !== 'relay')
  )
    return false
  const owner = project.workers.find((w) => w.id === issue.worker)
  if (!owner || owner.archived || owner.run?.stop) return false
  if (
    issue.task &&
    !project.tasks.some((t) => t.id === issue.task && t.worker === owner.id && t.status === 'blocked')
  )
    return false
  if (project.demo) return issue.request == null
  // A dynamic tool call waits on a live RPC. Imported threads can instead
  // leave a question as the final line of a completed turn.
  if (issue.request != null)
    return issue.method === 'relay' && !!owner.run?.turn && owner.run.task === issue.task
  return !!issue.task && !owner.run
}

export function resolveGroup(project, { ids, title, answer }, resolve) {
  if (
    !Array.isArray(ids) ||
    ids.length < 2 ||
    ids.length > 25 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => typeof id !== 'string' || !id) ||
    typeof title !== 'string' ||
    !title.trim() ||
    typeof answer !== 'string' ||
    !answer.trim()
  )
    throw new Error('Select 2 to 25 matching questions and enter an answer.')
  const issues = ids.map((id) => project.issues.find((i) => i.id === id))
  if (!issues.every((i) => eligible(project, i, title)))
    throw new Error('These questions changed. Review the remaining requests before answering.')

  // Validate the complete selection before the first reply. The provider
  // cannot atomically commit several responses, so record each success and
  // identify exactly what is left if the connection is lost part way through.
  const batch = {}
  const resolved = []
  for (const issue of issues) {
    try {
      resolve(issue, { answer }, batch)
      resolved.push(issue.id)
    } catch {
      return {
        resolved,
        remaining: ids.slice(resolved.length),
        error: 'Delivery stopped. Check the connection and review unanswered questions before retrying.',
      }
    }
  }
  return { resolved, remaining: [] }
}
