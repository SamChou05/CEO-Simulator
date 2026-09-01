// A root is near a limit once it has used 80%, or has just one turn
// remaining on a small budget. Zero means unlimited.
export const nearLimit = (used, cap) => used > 0 && used < cap && (used / cap >= 0.8 || cap - used === 1)
const reached = (used, cap) => cap > 0 && used >= cap
const priority = (row) => (row.held ? 0 : !row.highlight ? 3 : row.near || row.atLimit ? 1 : 2)

/**
 * Use task and message ancestry only for activity and navigation. The ledger
 * already includes descendants and peer turns in each root's current count.
 * @param {import('../types').Project} p
 * @param {import('./Usage').UsageSnapshot} usage
 * @returns {import('./Usage').ProgressRow[]}
 */
export function budgetProgress(p, usage) {
  if (!usage.roots.length) return []
  const tasks = new Map(p.tasks.map((t) => [t.id, t]))
  const workers = new Map(p.workers.map((w) => [w.id, w]))
  const messages = new Map(p.messages.map((m) => [m.id, m]))
  const active = new Set()
  const pending = new Set()
  const held = new Set(usage.waits.filter((w) => w.kind !== 'capacity').map((w) => w.workRoot ?? w.root))
  const ancestry = new Map()
  function taskRoot(id) {
    const path = new Set()
    while (id && !ancestry.has(id) && tasks.get(id)?.parent) {
      if (path.has(id)) return
      path.add(id)
      id = tasks.get(id).parent
    }
    const root = ancestry.get(id) ?? 'task:' + id
    for (const child of path) ancestry.set(child, root)
    return root
  }
  function messageRoot(m) {
    // Older replies may predate usageRoot. Follow the original question
    // before considering the respondent's unrelated assignment.
    const seen = new Set()
    while (m) {
      if (m.usageRoot) return m.usageRoot
      if (m.resume) return taskRoot(m.resume)
      const source = messages.get(m.replyTo)
      if (!source || seen.has(source.id)) return m.task ? taskRoot(m.task) : 'message:' + m.id
      seen.add(m.id)
      m = source
    }
  }

  for (const t of p.tasks) {
    if (t.status === 'completed' || t.status === 'cancelled') continue
    const key = taskRoot(t.id)
    pending.add(key)
    if (t.status === 'working') active.add(key)
  }
  for (const m of p.messages) {
    // Deferred context and in-flight steers cannot start another turn.
    // Dedicated deliveries already in progress are covered by run below.
    if (m.state === 'sent' && !m.defer && !m.attempt && !m.dismissed && !m.failed) pending.add(messageRoot(m))
  }
  for (const { run } of p.workers) {
    if (run) active.add(run.task ? taskRoot(run.task) : messageRoot(messages.get(run.delivery)))
  }

  const { limits } = usage
  const rows = usage.roots.map((root) => {
    const task = tasks.get(root.task)
    const message = messages.get(root.message)
    const running = active.has(root.root)
    const heldNow = held.has(root.root)
    const ceiling = usage.ceilings?.[root.root]
    const close =
      nearLimit(root.turns, limits.turns) ||
      nearLimit(root.peer, limits.peer) ||
      nearLimit(root.total, ceiling)
    const atLimit =
      reached(root.turns, limits.turns) || reached(root.peer, limits.peer) || reached(root.total, ceiling)
    return {
      root,
      ceiling,
      task,
      message,
      owner: workers.get(task?.worker ?? message?.to),
      active: running,
      near: close,
      atLimit,
      held: heldNow,
      highlight: !heldNow && (running || ((close || atLimit) && pending.has(root.root))),
    }
  })
  return rows.sort((a, b) => priority(a) - priority(b))
}
