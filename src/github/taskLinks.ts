import type { GitHubRef, Panel, Task, Worker } from '../types'
import type { MissionProject } from '../missions/plan'
import { missionChoices } from '../missions/missionChoices'
import type { Signals } from './watch'
import { assignmentState } from '../../server/github/links.mjs'

// The confirmation belongs to the pending assignment, never the saved
// GitHub reference, editable task context or local tracking record.
export type GitHubDraftPanel = Panel & { expectedGitHub?: string; watchSignals?: Signals }

export type Completion = { kind: 'task' | 'mission stage'; run?: string }

export function linkedTasks(project: MissionProject, github: GitHubRef) {
  const work = assignmentState(project, github)
  const completed = new Map<string, Completion>()
  const taskRuns = new Map<string, string>()
  function record(task: Task, kind: Completion['kind']) {
    if (task.status === 'completed')
      completed.set(JSON.stringify([task.id, task.attempts?.at(-1)?.id]), {
        kind,
        run: taskRuns.get(task.id),
      })
  }

  // Number repeated workflows exactly as Mission progress does, including
  // earlier runs for other items. Keep indirect stages out of Related tasks.
  const choices = work.relatedRuns.size ? missionChoices(project.missions) : []
  const missions = choices.flatMap(({ mission, name, timestamp }) => {
    const run = work.relatedRuns.get(mission.id)
    if (!run) return []
    let done = 0
    let cancelled = 0
    for (const task of run.assignments) {
      taskRuns.set(task.id, name)
      record(task, 'mission stage')
      if (task.status === 'completed') done++
      if (task.status === 'cancelled') cancelled++
    }
    const unfinished = run.assignments.length - done - cancelled
    return [{ id: mission.id, name, timestamp, done, cancelled, unfinished, unavailable: run.unavailable }]
  })
  for (const task of work.tasks) if (!taskRuns.has(task.id)) record(task, 'task')
  // Keep open and incomplete runs on the first page, preserving the
  // project order and the original run numbers within each group.
  const pending = (run: (typeof missions)[number]) => Number(!!(run.unfinished || run.unavailable))
  missions.sort((a, b) => pending(b) - pending(a))
  return { ...work, completed, missions, taskRuns }
}

// The host already publishes the effective agent and checkout version for
// mission review. Older snapshots and the demo omit it.
export function linkedOwnerVersion(worker?: Worker) {
  return worker?.missionVersion
}

export function taskOwner(workers: Worker[], id: string) {
  const owner = workers.find((worker) => worker.id === id)
  return owner ? owner.name + (owner.archived ? ' (archived)' : '') : 'Owner unavailable'
}
