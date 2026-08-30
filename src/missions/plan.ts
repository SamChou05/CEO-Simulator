import type { DecisionRef, Panel, Project, Worker } from '../types'
import { hasDecisionFields } from './workflowJson.mjs'

export type MissionSource = { github: import('../types').GitHubRef; stepId: string }
export type Mission = {
  decisionRefs?: DecisionRef[]
  schedule?: import('../../server/missions/schedules.mjs').ScheduleOrigin
  source?: MissionSource
  id: string
  at: number
  goal: string
  turnLimit?: number
  proposal?: Panel['proposal']
  proposalEdited?: boolean
  steps: { id: string; task: string }[]
}
export type MissionProject = Project & { missions?: Mission[] }

export type Vertex = { id: string; deps: string[] }
export type Step = Vertex & {
  title: string
  worker: string
  context: string
  expected: string
  files: string
  review: boolean
  codeDeps: string[]
}
export type Workflow = { goal: string; steps: Step[] }
// Only a draft can retain invalid input. Reloading it must not silently turn
// a mistyped cap into an unlimited launch.
export type Plan = Workflow & {
  decisionRefs?: DecisionRef[]
  source?: MissionSource
  missionId: string
  turnLimit?: number | string
}
export type Template = Workflow & { id: string; name: string }
export const stageLimit = 50

// Launch requirements are historical. After launch each task can be
// reconfirmed or edited independently. Never export decision IDs or text.
export function decisionNotice(run: Mission) {
  if (!run.decisionRefs?.length || !validPins(run.decisionRefs)) return
  const count = run.decisionRefs.length
  return (
    count +
    (count === 1 ? ' decision' : ' decisions') +
    ' required on every stage at launch. See each task in Relay for current versions.'
  )
}

export function validTurnLimit(value: unknown): value is number | undefined {
  return (
    value === undefined ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000)
  )
}

export function draftLimit(input: string) {
  if (!input) return undefined
  const value = Number(input)
  return /^\d+$/.test(input) && validTurnLimit(value) ? value : input
}

export function blankStep(p: Project, owner?: string): Step {
  const active = p.workers.filter((w) => !w.archived)
  return {
    id: crypto.randomUUID(),
    title: '',
    worker: active.find((w) => w.id === owner)?.id || (active.length === 1 ? active[0].id : ''),
    context: '',
    files: '',
    expected: '',
    review: !!p.defaultReview,
    deps: [],
    codeDeps: [],
  }
}

export function newPlan(p: Project, owner?: string): Plan {
  return { missionId: crypto.randomUUID(), goal: '', steps: [blankStep(p, owner)] }
}

export function instantiate(workflow: Workflow): Plan {
  const { goal, steps } = workflow
  if (hasDecisionFields(workflow)) throw new Error('Required decisions cannot be copied into another plan.')
  const ids = new Map(steps.map((s) => [s.id, crypto.randomUUID()]))
  const map = (id: string) => ids.get(id)!
  return {
    missionId: crypto.randomUUID(),
    goal,
    steps: steps.map((s) => ({ ...s, id: map(s.id), deps: s.deps.map(map), codeDeps: s.codeDeps.map(map) })),
  }
}

// Each row can start once all its incoming edges are satisfied. Keep input
// order within a row, including when a user adds a prerequisite out of order.
export function layers<T extends Vertex>(nodes: T[]): T[][] | undefined {
  const pending = new Set(nodes.map((n) => n.id))
  const seen = new Set<string>()
  const rows: T[][] = []
  if (pending.size !== nodes.length) return
  while (pending.size) {
    const row = nodes.filter((n) => pending.has(n.id) && n.deps.every((d) => seen.has(d)))
    if (!row.length) return
    for (const n of row) {
      pending.delete(n.id)
      seen.add(n.id)
    }
    rows.push(row)
  }
  return rows
}

// Connecting any of these nodes back to the selected stage would form a cycle.
export function descendants(steps: Vertex[], id: string) {
  const blocked = new Set([id])
  for (const row of layers(steps) || []) {
    for (const step of row) if (step.deps.some((dep) => blocked.has(dep))) blocked.add(step.id)
  }
  return blocked
}

export function removeStep(steps: Step[], id: string) {
  return steps
    .filter((s) => s.id !== id)
    .map((s) => ({
      ...s,
      deps: s.deps.filter((d) => d !== id),
      codeDeps: s.codeDeps.filter((d) => d !== id),
    }))
}

export function problem(plan: Plan, owners: Worker[]) {
  if (!validTurnLimit(plan.turnLimit))
    return { message: 'Enter a mission turn limit from 0 to 1,000,000 in whole turns.', field: 'turnLimit' }
  if (!plan.goal.trim()) return { message: 'Enter a mission goal.' }
  if (!layers(plan.steps)) return { message: 'Fix missing prerequisites or a cycle before launch.' }
  for (const [index, step] of plan.steps.entries()) {
    if (!step.title.trim()) return { message: 'Enter a goal for stage ' + (index + 1) + '.', step }
    if (!owners.some((w) => w.id === step.worker && !w.archived))
      return { message: 'Choose an active owner for stage ' + (index + 1) + '.', step }
  }
}

const validId = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(v)
function links(v: unknown): v is string[] {
  return Array.isArray(v) && v.length < stageLimit && v.every(validId) && new Set(v).size === v.length
}
export function validWorkflow(v: Workflow) {
  return (
    typeof v?.goal === 'string' &&
    v.goal.length <= 4000 &&
    Array.isArray(v.steps) &&
    v.steps.length > 0 &&
    v.steps.length <= stageLimit &&
    !hasDecisionFields(v) &&
    v.steps.every(
      (s) =>
        validId(s?.id) &&
        [s.title, s.worker, s.context, s.expected, s.files].every((t) => typeof t === 'string') &&
        typeof s.review === 'boolean' &&
        links(s.deps) &&
        links(s.codeDeps) &&
        s.codeDeps.every((d) => s.deps.includes(d)),
    ) &&
    !!layers(v.steps)
  )
}

// Portable workflows and source-specific drafts cannot carry project pins.
// Only the ordinary mission editor opts into restoring reviewed references.
export function validPins(refs: DecisionRef[]) {
  return (
    Array.isArray(refs) &&
    refs.every(
      (ref) =>
        typeof ref?.id === 'string' &&
        ref.id.trim() &&
        Number.isSafeInteger(ref.revision) &&
        ref.revision > 0 &&
        Object.keys(ref).length === 2,
    ) &&
    new Set(refs.map((ref) => ref.id)).size === refs.length
  )
}

export function readPlan(text: string, allowDecisions = false): Plan | undefined {
  if (!text) return
  try {
    const v = JSON.parse(text)
    if (!validId(v?.missionId)) return
    if (v.decisionRefs !== undefined) {
      if (!allowDecisions || v.source || !validPins(v.decisionRefs)) return
      if (!v.decisionRefs.length) delete v.decisionRefs
    }
    if (validWorkflow({ goal: v.goal, steps: v.steps })) return v
  } catch {
    /* Ignore incomplete browser data. */
  }
}

export function readTemplates(text: string): Template[] {
  if (!text) return []
  try {
    const rows = JSON.parse(text)
    if (Array.isArray(rows))
      return rows.filter(
        (v) => validId(v?.id) && typeof v.name === 'string' && v.name.trim() && validWorkflow(v),
      )
  } catch {
    /* Keep the editor usable when browser storage is corrupt. */
  }
  return []
}
