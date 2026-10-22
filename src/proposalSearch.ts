import type { MissionProject } from './missions/plan'
import type { Issue, Panel, Project, Worker } from './types'

// Keep identifiers scoped to one snapshot of one project. A historical issue
// must never acquire a newer planning task's review or launch destination.
export function proposalSearch(p: MissionProject, query: string) {
  const tasks = new Map(p.tasks.map((t) => [t.id, t]))
  const missions = new Map(p.missions?.map((m) => [m.id, m]))
  const phrase = query.trim().toLowerCase()
  const terms = phrase.split(/\s+/)
  return (issue: Issue) => {
    if (issue.kind !== 'review' || !issue.proposalId || !issue.task) return
    const task = tasks.get(issue.task)
    const plan = task?.proposal
    if (
      !task?.planOnly ||
      !plan ||
      plan.id !== issue.proposalId ||
      task.worker !== issue.worker ||
      plan.worker !== issue.worker ||
      typeof plan.goal !== 'string' ||
      !Array.isArray(plan.steps)
    )
      return

    const run = plan.mission ? missions.get(plan.mission) : undefined
    const mission = run?.proposal?.id === plan.id && run.proposal.task === task.id ? run : undefined
    let panel: Panel = { kind: 'issue', id: issue.id }
    let state = 'Proposal'
    if (issue.closed) {
      if (task.status === 'completed' && plan.mission) {
        state = 'Launched'
        panel = mission ? { kind: 'missions', id: mission.id } : { kind: 'task', id: task.id }
      } else if (task.status === 'cancelled' && plan.declinedAt) {
        state = 'Declined'
        panel = { kind: 'task', id: task.id }
      } else return
    }

    // Users can remember either the original wording or the edited launch.
    const titles = [
      plan.goal,
      mission?.goal,
      ...plan.steps.map((s) => s?.title),
      ...(mission?.steps?.map((s) => tasks.get(s.task)?.title) ?? []),
      task.title,
    ]
    let title = plan.goal
    let best = 0
    for (const candidate of titles) {
      if (typeof candidate !== 'string') continue
      const lower = candidate.toLowerCase()
      if (lower.includes(phrase)) {
        title = candidate
        break
      }
      const score = terms.filter((word) => lower.includes(word)).length
      if (score > best) {
        best = score
        title = candidate
      }
    }
    const context = title === plan.goal ? mission?.goal : plan.goal
    const source = ['mission proposal', issue.title, state, ...titles].join(' ')
    return { title, state, context: context === title ? undefined : context, source, panel }
  }
}

// The structured reply is reachable from the thread's Original response.
// Search the reviewed fields instead of rendering drafts or JSON fragments.
export function planningReplies(p: Project) {
  const replies = new Map<string, Set<string>>()
  const incomplete: { worker: string; start: number; end: number }[] = []
  for (const t of p.tasks) {
    if (t.proposal?.message) {
      const { worker, message } = t.proposal
      const ids = replies.get(worker) ?? new Set<string>()
      replies.set(worker, ids.add(message))
    }
    if (!t.planOnly) continue
    // A failed or interrupted draft has no saved message ID. Only omit
    // structured agent output within that worker's planning attempt.
    for (const a of t.attempts ?? []) {
      if (a.endedAt && (!t.proposal?.message || a.id !== t.proposal.attempt))
        incomplete.push({ worker: a.worker, start: a.startedAt, end: a.endedAt })
    }
  }
  return (w: Worker, c: Worker['chat'][number]) => {
    if (c.role !== 'agent') return false
    // Forks inherit the marked reply without the source agent's planning task.
    if (c.planningReply === true) return true
    if (w.run?.planningMessage === c.id || replies.get(w.id)?.has(c.id)) return true
    return (
      /^\s*\{/.test(c.text) && incomplete.some((a) => a.worker === w.id && c.at >= a.start && c.at <= a.end)
    )
  }
}
