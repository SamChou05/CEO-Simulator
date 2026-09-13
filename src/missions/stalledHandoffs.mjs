// A peerQuestion is the coordinator's durable escalation *after* the
// recipient's turn ended. A receipt alone (including a developer's mission
// question) is not evidence that an assignment has stopped progressing.
// Only relabel an existing Inbox action. Never create or persist a nudge.
export function stalledHandoffs(project, graph, environment) {
  const { tasks, workers, issues, stages, affected, items } = graph
  // Historical comparison views lack live connection and capacity data.
  if (
    !environment ||
    !items.length ||
    items.some((item) => item.panel.kind !== 'issue' || !issues.get(item.panel.id)?.peerQuestion)
  )
    return
  if (project.demo || project.paused || project.activityStale || project.storageHold) return
  const capacity = environment.capacity
  if (capacity?.limit && capacity.occupied >= capacity.limit) return
  const { usage } = project
  const limit = usage?.limits?.concurrent
  if (limit && usage.workers?.filter((row) => row.active).length >= limit) return

  const involved = new Set()
  /** @type {Map<string,import('../types').Message>} */
  const handoffs = new Map()
  const messages = new Map()
  const pending = new Set()
  const answered = new Set()
  for (const m of project.messages) {
    messages.set(m.id, messages.has(m.id) ? undefined : m)
    if (affected.has(m.task) && m.kind === 'question' && !m.dismissed && m.state !== 'acted')
      pending.add(m.id)
    if (m.replyTo) answered.add(m.replyTo)
  }
  for (const item of items) {
    const issue = issues.get(item.panel.id)
    if (issue?.kind !== 'question' || issue.closed || !issue.message || !pending.has(issue.message)) return
    const task = tasks.get(issue.task)
    const m = messages.get(issue.message)
    if (
      !task?.peer ||
      task.worker !== issue.worker ||
      !m ||
      m.kind !== 'question' ||
      m.task !== task.id ||
      m.from !== task.worker ||
      m.to === m.from ||
      m.state !== 'received' ||
      !m.attempt ||
      m.failed ||
      m.dismissed ||
      answered.has(m.id)
    )
      return
    pending.delete(m.id)
    involved.add(m.to)
    handoffs.set(issue.id, m)
  }

  if (pending.size) return

  // Include external prerequisites and delegates still being collected by
  // a lead. Every unfinished stage must be waiting behind these questions.
  const held = new Set(items.flatMap((item) => item.stages))
  for (const [id, number] of stages) {
    const task = tasks.get(id)
    if (!task || (affected.has(id) && !held.has(number))) return
  }
  for (const id of affected.keys()) {
    const task = tasks.get(id)
    if (
      task.status !== 'waiting' ||
      task.waitReason ||
      task.checkReason ||
      task.checkRuns?.at(-1)?.status === 'running' ||
      (task.requireCheck && task.checkRuns?.at(-1)?.status !== 'passed')
    )
      return
    involved.add(task.worker)
  }
  for (const id of involved) {
    const w = workers.get(id)
    if (!w || w.archived || w.run || w.queuePaused || w.effortHold || environment.offline(w)) return
  }
  if (project.issues.some((i) => !i.closed && involved.has(i.worker) && !handoffs.has(i.id))) return
  if (usage?.waits?.some((wait) => involved.has(wait.worker) || affected.has(wait.task))) return
  return handoffs
}
