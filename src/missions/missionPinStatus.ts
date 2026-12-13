import { decisionRevision, readableDecision } from '../../server/decision-gates.mjs'
import { derivedIssuePanel } from '../attention/workGate.mjs'
import { live } from '../model'
import type { DecisionRef, Issue, Panel, Task } from '../types'
import { uniqueById } from './missionChoices'
import { stageLimit, validPins, type MissionProject } from './plan'
import { stageAssignments } from './stageAssignments'

type State = 'current' | 'changed' | 'withdrawn' | 'missing' | 'removed'
export type PinRow = {
  stage: number
  targetKey: string
  title: string
  status: Task['status']
  revision?: number
  state: State
  category: 'affected' | 'current' | 'removed' | 'historical'
  panel: Panel
  action: string
}
export type PinGroup = {
  id: string
  text?: string
  revision?: number
  withdrawn?: boolean
  launchRevision?: number
  affected: number
  rows: PinRow[]
}

// IssueDetail offers the changed-result acknowledgment only for this exact
// list of current revisions. Synthetic issue IDs route to other panels.
function reviewFor(issues: Issue[]) {
  const unique = new Set(uniqueById(issues))
  const reviews = new Map<string, Issue | undefined>()
  for (const i of issues) {
    if (!i?.task || i.closed || i.kind !== 'review') continue
    reviews.set(i.task, reviews.has(i.task) ? undefined : i)
  }
  return (task: Task, changes: DecisionRef[]) => {
    const issue = reviews.get(task.id)
    if (
      issue &&
      unique.has(issue) &&
      issue.worker === task.worker &&
      !issue.proposalId &&
      !derivedIssuePanel(issue.id) &&
      changes.length &&
      Array.isArray(issue.reviewChanges) &&
      issue.reviewChanges.length === changes.length &&
      changes.every(
        ({ id, revision }, i) =>
          issue.reviewChanges?.[i]?.id === id && issue.reviewChanges[i].revision === revision,
      )
    )
      return issue.id
  }
}

function target(t: Task, state: State, held: boolean, review?: string): Pick<PinRow, 'panel' | 'action'> {
  const panel: Panel = { kind: 'task', id: t.id }
  if (state !== 'current' && state !== 'removed' && live(t) && !held) {
    if (review) return { panel: { kind: 'issue', id: review }, action: 'Review result' }
    if (['waiting', 'queued', 'failed', 'interrupted'].includes(t.status))
      return state === 'changed'
        ? { panel, action: 'Review decision' }
        : { panel: { ...panel, tab: 'edit' }, action: 'Edit task' }
  }
  return { panel, action: 'View task' }
}

function stateFor(group: PinGroup, revision: number): State {
  if (group.withdrawn) return 'withdrawn'
  if (!group.revision || revision > group.revision) return 'missing'
  return revision === group.revision ? 'current' : 'changed'
}

// Only direct requirements matter here. A downstream wait is already
// represented in Review blockers and must not imply a pin on the dependent.
export function missionPinStatus(p: MissionProject, runId: string) {
  const run = uniqueById(p.missions ?? []).find((m) => m.id === runId)
  if (!run || !Array.isArray(run.steps) || !run.steps.length || run.steps.length > stageLimit) return
  const launched = run.decisionRefs === undefined ? [] : run.decisionRefs
  const validLaunch = validPins(launched)
  if (validLaunch && !launched.length) {
    const ids = new Set(run.steps.map((s) => s?.task))
    if (
      !p.tasks.some(
        (t) =>
          ids.has(t?.id) &&
          t?.decisionRefs !== undefined &&
          (!Array.isArray(t.decisionRefs) || t.decisionRefs.length),
      )
    )
      return
  }

  const tasks = stageAssignments(p, run)
  const notes = new Map(
    uniqueById(p.notes ?? [])
      .filter(readableDecision)
      .map((n) => [n.id, n]),
  )
  const groups = new Map<string, PinGroup>()
  function get(id: string) {
    const known = groups.get(id)
    if (known) return known
    const note = notes.get(id)
    const group: PinGroup = {
      id,
      revision: note && decisionRevision(note),
      text: note?.text,
      withdrawn: note?.withdrawn,
      rows: [],
      affected: 0,
    }
    groups.set(id, group)
    return group
  }
  const original = validLaunch ? launched : []
  for (const pin of original) get(pin.id).launchRevision = pin.revision
  const unavailable: number[] = []
  const review = reviewFor(p.issues)
  const owners = new Set(uniqueById(p.workers).map((w) => w.id))
  const running = new Set(p.workers.map((w) => w.run?.task))
  let affected = 0
  let open = 0
  tasks.forEach((t, i) => {
    const stage = i + 1
    if (
      !t ||
      (original.length && t.decisionRefs === undefined) ||
      (t.decisionRefs !== undefined && !validPins(t.decisionRefs))
    ) {
      unavailable.push(stage)
      return
    }
    const refs = t.decisionRefs ?? []
    const pins = new Map<string, { revision?: number; state: State }>()
    const changes: DecisionRef[] = []
    for (const { id, revision } of refs) {
      const group = get(id)
      const state = stateFor(group, revision)
      pins.set(id, { revision, state })
      if (state !== 'current') changes.push({ id, revision: group.revision ?? 0 })
    }
    const result = t.status === 'blocked' ? review(t, changes) : undefined
    const held = !owners.has(t.worker) || running.has(t.id) || t.checkRuns?.at(-1)?.status === 'running'
    // Holding Space across a snapshot must not open a replacement assignment
    // or a result review with different requirements under the same issue ID.
    const targetKey = JSON.stringify([
      t.id,
      t.status,
      t.worker,
      t.assignmentVersion,
      held,
      result,
      result && changes,
    ])
    if (live(t) && refs.length) open++
    if (live(t) && changes.length) affected++
    // A known launch requirement can be removed by editing an assignment.
    // Later task-only pins say nothing about stages that never selected them.
    for (const { id } of original) if (!pins.has(id)) pins.set(id, { state: 'removed' })
    for (const [id, { revision, state }] of pins) {
      const group = get(id)
      const category = !live(t)
        ? 'historical'
        : state === 'removed' || state === 'current'
          ? state
          : 'affected'
      if (category === 'affected') group.affected++
      group.rows.push({
        stage,
        targetKey,
        title: t.title,
        status: t.status,
        revision,
        state,
        category,
        ...target(t, state, held, result),
      })
    }
  })
  return {
    affected,
    open,
    unavailable,
    validLaunch,
    stages: run.steps.length,
    groups: [...groups.values()].sort((a, b) => b.affected - a.affected),
  }
}
