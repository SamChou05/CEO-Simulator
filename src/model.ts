import { startedRuns } from './work/startedRuns'
import type { Issue, Project, Status, Worker, Task, Panel, Log } from './types'
import { isPermission } from './attention/signals.mjs'
export const statuses: Record<Status, string> = {
  idle: 'Idle',
  working: 'Working',
  blocked: 'Needs you',
  waiting: 'Waiting',
  queued: 'Queued',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
  completed: 'Completed',
  failed: 'Failed',
}
export const live = (t: Task) => !['completed', 'cancelled'].includes(t.status)
export function assignment(p: Project, w: Worker) {
  return ['working', 'blocked', 'waiting', 'queued', 'interrupted', 'failed']
    .map((s) => p.tasks.find((t) => t.worker === w.id && t.status === s))
    .find(Boolean)
}
// A standalone message turn can run while a different assignment waits.
export function currentTask(p: Project, w: Worker) {
  if (!w.run) return assignment(p, w)
  return p.tasks.find((t) => t.worker === w.id && t.id === w.run?.task)
}
// These reviews hold one exchange or assignment. Other work can continue.
export const blocksWorker = (issue: Issue) =>
  !issue.closed && !['exchange', 'check', 'decision change'].includes(issue.kind)
export function priorityIssue(issues: readonly Issue[]) {
  return (
    issues.find((i) => !i.closed && isPermission(i)) ||
    issues.find(blocksWorker) ||
    issues.find((i) => !i.closed)
  )
}
export function status(p: Project, w: Worker): Status {
  if (p.issues.some((i) => i.worker === w.id && blocksWorker(i))) return 'blocked'
  if (w.run) return 'working'
  return assignment(p, w)?.status || 'idle'
}
export const by = (p: Project, id?: string) => p.workers.find((w) => w.id === id)
export const label = (p: Project, id?: string) => by(p, id)?.name || 'You'
export function elapsed(at: number) {
  const s = Math.max(0, (Date.now() - at) / 1000)
  return s < 60
    ? 'now'
    : s < 3600
      ? Math.floor(s / 60) + 'm'
      : s < 86400
        ? Math.floor(s / 3600) + 'h'
        : Math.floor(s / 86400) + 'd'
}

export function destination(p: Project, e: Log): Panel {
  const id = e.ref
  if (e.kind === 'lookup') {
    // History may extend beyond p.events. Pass only the receipt identity,
    // never a note anchor that might now select a different revision.
    if (e.lookup === undefined) return { kind: 'brief', id }
    return {
      kind: 'brief',
      lookupEvent: { project: e.lookup?.project, id: e.id, at: e.at, worker: e.worker },
    }
  }
  if (e.kind === 'task' && e.startedAttempt !== undefined && id) {
    const run = startedRuns(p)(e)
    return {
      kind: 'task',
      id,
      tab: 'attempt',
      startedEvent: { project: p.id, id: e.id, at: e.at },
      ...(run && { source: run.attempt.id, worker: run.attempt.worker, expectedRun: run.expectedRun }),
    }
  }
  if (e.kind === 'mission' && id) return { kind: 'missions', id }
  if (p.messages.some((x) => x.id === id)) return { kind: 'message', id }
  if (p.issues.some((x) => x.id === id)) return { kind: 'issue', id }
  if (p.tasks.some((x) => x.id === id)) return { kind: 'task', id }
  if (e.kind === 'note' || e.kind === 'brief') return { kind: 'brief', id }
  if (e.worker)
    return {
      kind: 'thread',
      id: e.worker,
      tab: ['command', 'file'].includes(e.kind) ? 'activity' : undefined,
      source: e.ref,
    }
  return { kind: 'event', id: e.id }
}
