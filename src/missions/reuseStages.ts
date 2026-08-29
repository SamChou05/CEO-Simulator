import type { Task } from '../types'
import { uniqueById } from './missionChoices'
import { stageLimit, validWorkflow, type MissionProject, type Step, type Workflow } from './plan'
import type { RunRef } from './runSelection'

// The coordinator includes both backlinks on stage assignments.
type StageTask = Task & { mission?: string; step?: string }
type Layout = { ok: true; workflow: Workflow } | { ok: false; reason: string }

const unavailable = (reason: string): Layout => ({ ok: false, reason })
const validId = (id: unknown) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id)

function edges(keys: string[], byTask: Map<string, string>) {
  if (!Array.isArray(keys) || keys.length >= stageLimit) return
  const ids = []
  for (const key of keys) {
    const id = byTask.get(key)
    if (!id) return
    ids.push(id)
  }
  return ids
}

/**
 * Preview the current internal graph. Live assignment text can include imported
 * data and execution feedback. Construct each blank stage from scratch.
 * Only instantiate this workflow on explicit creation of a separate draft.
 */
export function reuseStageLayout(p: MissionProject, ref: RunRef): Layout {
  const runs = p?.missions ?? []
  const run = uniqueById(runs).find((m) => m.id === ref?.mission)
  if (!run || !validId(run.id) || typeof p.id !== 'string' || !p.id.trim() || ref.project !== p.id)
    return unavailable('Choose a single available mission in this project.')

  if (run.decisionRefs !== undefined && (!Array.isArray(run.decisionRefs) || run.decisionRefs.length))
    return unavailable(
      'This mission required decisions at launch. Start a new manual plan to choose current decisions.',
    )

  const stages = run.steps
  if (!Array.isArray(stages) || !stages.length || stages.length > stageLimit)
    return unavailable('The saved stage list is incomplete or too large.')

  // Submitted order can differ from task queue order. Resolve forward edges
  // only through recorded task links, never by parsing a task ID or title.
  const byTask = new Map<string, string>()
  const seen = new Set<string>()
  for (const [i, stage] of stages.entries()) {
    if (
      !validId(stage?.id) ||
      seen.has(stage.id) ||
      typeof stage.task !== 'string' ||
      !stage.task.trim() ||
      byTask.has(stage.task)
    )
      return unavailable('A stage or its assignment is missing or repeated.')
    seen.add(stage.id)
    byTask.set(stage.task, 'stage-' + (i + 1))
  }
  if (
    runs.some(
      (other) =>
        other !== run && Array.isArray(other?.steps) && other.steps.some((stage) => byTask.has(stage?.task)),
    )
  )
    return unavailable('Another mission claims one of these stage assignments.')

  const tasks = new Map<string, StageTask>()
  for (const task of uniqueById(p.tasks)) if (byTask.has(task.id)) tasks.set(task.id, task)
  const steps: Step[] = []
  for (const [i, stage] of stages.entries()) {
    const task = tasks.get(stage.task)
    const label = 'Stage ' + (i + 1)
    if (!task || task.mission !== run.id || task.step !== stage.id || task.parent != null || task.planOnly)
      return unavailable(label + ' has a missing or ambiguous assignment.')
    // Skipping a cancelled input removes even its code edge from the live graph.
    if (task.status === 'cancelled')
      return unavailable(label + ' was cancelled. Other stages may have skipped it as a prerequisite.')
    if (
      (task.requireCheck !== undefined && task.requireCheck !== false) ||
      (task.decisionRefs !== undefined && (!Array.isArray(task.decisionRefs) || task.decisionRefs.length)) ||
      (task.review !== undefined && typeof task.review !== 'boolean')
    )
      return unavailable(label + ' has requirements the planner cannot reproduce.')

    const deps = edges(task.deps, byTask)
    const codeDeps = edges(task.codeDeps === undefined ? [] : task.codeDeps, byTask)
    if (!deps || !codeDeps) return unavailable(label + ' has a missing, invalid or external prerequisite.')
    if (p.demo && codeDeps.length)
      return unavailable(label + ' needs a Git checkout for its code prerequisites.')

    steps.push({
      id: byTask.get(stage.task)!,
      worker: '',
      title: '',
      context: '',
      files: '',
      expected: '',
      // A fresh review may be requested. No earlier acceptance is carried over.
      review: !!p.defaultReview || task.review === true,
      deps,
      codeDeps,
    })
  }
  const workflow = { goal: '', steps }
  return validWorkflow(workflow)
    ? { ok: true, workflow }
    : unavailable('The stage dependencies are inconsistent or circular.')
}
