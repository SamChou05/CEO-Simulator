import type { Task } from '../types'
import { uniqueById } from './missionChoices'
import type { Mission, MissionProject } from './plan'

export type Assignment = Task & { mission?: string; step?: string }

// The launch order supplies the stage numbers. Only one assignment with
// matching backlinks and a single claim across runs can represent a stage.
export function stageAssignments(p: MissionProject, run: Mission) {
  const tasks = new Map(uniqueById<Assignment>(p.tasks).map((t) => [t.id, t]))
  const steps = new Set(uniqueById(run.steps))
  const claims = new Map<string, number>()
  for (const m of p.missions ?? []) {
    if (!Array.isArray(m?.steps)) continue
    for (const s of m.steps) if (s?.task) claims.set(s.task, (claims.get(s.task) ?? 0) + 1)
  }
  return run.steps.map((step) => {
    const t = tasks.get(step?.task)
    if (
      t &&
      steps.has(step) &&
      claims.get(t.id) === 1 &&
      t.mission === run.id &&
      t.step === step.id &&
      t.parent == null &&
      !t.planOnly &&
      !t.proposal
    )
      return t
  })
}
