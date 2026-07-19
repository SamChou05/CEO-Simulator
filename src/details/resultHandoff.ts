import type { Attempt, Project, Task } from '../types'

function unique<T extends { id: string }>(rows: T[], id: string) {
  if (!id) return
  const matches = rows.filter((row) => row.id === id)
  return matches.length === 1 ? matches[0] : undefined
}

export function eligibleResult(p: Project, t?: Task): Attempt | undefined {
  if (
    !t ||
    p.demo ||
    unique(p.tasks, t.id) !== t ||
    t.status !== 'completed' ||
    !t.assignmentVersion ||
    t.planOnly ||
    t.proposal ||
    !unique(p.workers, t.worker) ||
    typeof t.result !== 'string' ||
    !t.result.trim() ||
    t.result.trim() === 'Turn completed.'
  )
    return
  const a = t.attempts?.at(-1)
  if (!a?.turn || a.status !== 'completed' || a.worker !== t.worker || unique(t.attempts!, a.id) !== a) return
  return a
}

export function priorResults(p: Project, t: Task, target: Project, to: string): string[] {
  const attempt = eligibleResult(p, t)
  if (!attempt) return []
  return target.tasks
    .filter(
      ({ handoff }) =>
        handoff?.to === to &&
        handoff.source?.project === p.id &&
        handoff.source.task === t.id &&
        handoff.source.attempt === attempt.id,
    )
    .map((item) => item.id)
    .sort()
}

// A project, task and worker can share IDs and names with peers elsewhere.
// Anchor to the receiving snapshot first, then resolve the source by exact IDs.
export function resultSource(projects: Project[], t: Task) {
  const { handoff, evidence } = t
  const s = handoff?.source
  if (
    !s ||
    handoff?.to !== t.worker ||
    evidence?.kind !== 'result' ||
    evidence.edited !== false ||
    typeof evidence.text !== 'string' ||
    !evidence.text.trim()
  )
    return
  const owners = projects.filter((p) => p.tasks.includes(t))
  const target = owners[0]
  if (
    owners.length !== 1 ||
    target.demo ||
    target.id === s.project ||
    unique(projects, target.id) !== target ||
    unique(target.tasks, t.id) !== t ||
    !unique(target.workers, t.worker)
  )
    return
  const project = unique(projects, s.project)
  if (!project) return
  const task = unique(project.tasks, s.task)
  if (
    !task?.result ||
    task.worker !== s.worker ||
    task.assignmentVersion !== s.version ||
    !s.attempt ||
    eligibleResult(project, task)?.id !== s.attempt
  )
    return
  const { start, end } = s
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end > task.result.length ||
    /[\ud800-\udfff]/u.test(evidence.text) ||
    task.result.slice(start, end) !== evidence.text
  )
    return
  return { project, task }
}
