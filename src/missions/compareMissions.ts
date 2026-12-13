import { attemptAccount } from '../../server/accounts/routing.mjs'
import { identifier } from '../../server/attempt-evidence.mjs'
import { githubRef } from '../../server/github/ref.mjs'
import { validateMissionSource } from '../../server/github/mission-source.mjs'
import { blocksWorker } from '../model'
import type { Attempt, Task, Worker } from '../types'
import { uniqueById } from './missionChoices'
import { stageStatus } from './missionReportDetails'
import { layers, stageLimit, type Mission, type MissionProject } from './plan'
import { missionStalls } from './ProgressStalls.mjs'
import type { RunRef } from './runSelection'

type Assignment = Task & { mission?: string; step?: string }
const text = (id?: string): id is string => typeof id === 'string' && !!id.trim()

// Check records describe a particular checkout and owner. Even a passed
// check is historical, never evidence of authorization for a future turn.
function lastCheck(task: Task) {
  const runs = Array.isArray(task.checkRuns) ? task.checkRuns : []
  const last = runs.at(-1)
  if (!last) return task.requireCheck ? { label: 'Check required', failed: false } : undefined
  if (!text(last.id) || runs.filter((r) => r?.id === last.id).length !== 1)
    return { label: 'Check history unavailable', failed: false }
  const previous = task.checkGeneration && 'generation' in last && last.generation !== task.checkGeneration
  const label = [
    'Last check ' + (last.status === 'timedOut' ? 'timed out' : last.status),
    last.name,
    last.worker !== task.worker && 'previous owner',
    previous && 'previous requirement',
    task.requireCheck && 'check required',
  ]
    .filter(Boolean)
    .join(' · ')
  return { id: last.id, label, failed: last.status === 'failed' || last.status === 'timedOut' }
}

// A charged start may have no acknowledgement. Count only recorded turns
// on the stage tasks, excluding delegates, deliveries and ambiguous attempts.
function confirmedTurns(p: MissionProject, workers: Map<string, Worker>) {
  const ids = new Map<string, number>()
  const turns = new Map<string, Attempt>()
  const collisions = new Map<string, Attempt[]>()
  for (const record of [...p.tasks, ...p.messages]) {
    for (const a of record.attempts ?? []) {
      if (!a) continue
      ids.set(a.id, (ids.get(a.id) ?? 0) + 1)
      if (!text(a.turn)) continue
      const first = turns.get(a.turn)
      if (!first) turns.set(a.turn, a)
      else {
        const group = collisions.get(a.turn)
        if (group) group.push(a)
        else collisions.set(a.turn, [first, a])
      }
    }
  }
  // Native IDs are account-local. Only relax a collision when every
  // recorded attempt (including messages) proves a different account.
  for (const [turn, group] of collisions) {
    const accounts = new Set<string>()
    for (const a of group) {
      const account = attemptAccount(a, workers.get(a.worker))
      if (
        !account ||
        accounts.has(account) ||
        ![turn, a.id, a.worker].every(identifier) ||
        ids.get(a.id) !== 1
      ) {
        turns.delete(turn)
        break
      }
      accounts.add(account)
    }
  }
  return (tasks: Task[]) => {
    if (p.demo) return
    let n = 0
    for (const task of tasks) {
      for (const a of task.attempts ?? []) {
        if (!text(a?.turn)) continue
        if (!text(a.id) || ids.get(a.id) !== 1 || !turns.has(a.turn)) return
        n++
      }
    }
    return n || undefined
  }
}

function inspectRuns(p: MissionProject) {
  const tasks = new Map(uniqueById<Assignment>(p.tasks).map((t) => [t.id, t]))
  const workers = new Map(uniqueById(p.workers).map((w) => [w.id, w]))
  const names = new Map<string, number>()
  for (const { name } of workers.values()) names.set(name, (names.get(name) ?? 0) + 1)
  const owner = (id: string) => {
    const name = workers.get(id)?.name
    return !name ? 'Owner unavailable' : names.get(name) === 1 ? name : name + ' · ' + id
  }
  const claims = new Map<string, number>()
  for (const run of p.missions ?? []) {
    if (!Array.isArray(run?.steps)) continue
    for (const s of run.steps) claims.set(s?.task, (claims.get(s?.task) ?? 0) + 1)
  }
  const requests = p.issues.filter((i) => !i.task && i.kind !== 'budget' && blocksWorker(i))
  const turns = confirmedTurns(p, workers)
  return (mission: Mission) => {
    const { steps } = mission
    if (
      !Array.isArray(steps) ||
      !steps.length ||
      steps.length > stageLimit ||
      uniqueById(steps).length !== steps.length
    )
      return
    const assignments: Assignment[] = []
    for (const step of steps) {
      const t = tasks.get(step.task)
      if (
        !t ||
        claims.get(t.id) !== 1 ||
        t.mission !== mission.id ||
        t.step !== step.id ||
        t.parent != null ||
        t.planOnly ||
        t.proposal ||
        !Array.isArray(t.deps) ||
        (t.codeDeps !== undefined && !Array.isArray(t.codeDeps))
      )
        return
      assignments.push(t)
    }
    const { items, breakdown, gates, threads } = missionStalls(p, mission, requests)
    const rows = assignments.map((task, index) => ({
      id: task.id,
      number: index + 1,
      title: task.title,
      status: stageStatus(task),
      owner: owner(task.worker),
      direct:
        !!gates.get(task.id)?.direct ||
        threads.has(task.id) ||
        ['interrupted', 'failed', 'blocked'].includes(task.status),
      check: lastCheck(task),
      // Items already represent distinct interventions. Keep multiplicity
      // so a second request of the same kind still registers as a change.
      causes: items
        .filter((b) => b.stages.includes(index + 1))
        .map((b) => b.cause)
        .sort(),
    }))
    const view = {
      rows,
      items,
      breakdown,
      turns: turns(assignments),
      complete: assignments.filter((t) => t.status === 'completed').length,
      cancelled: assignments.filter((t) => t.status === 'cancelled').length,
    }
    return { mission, assignments, view }
  }
}
type Inspected = NonNullable<ReturnType<ReturnType<typeof inspectRuns>>>
export type RunSnapshot = Inspected['view']
export type StageSnapshot = RunSnapshot['rows'][number]

// Saved templates acquire new stage IDs on every launch. IDs and ordinals
// have meaning only inside a run. Compare *current definitions* under an
// exact one-to-one mapping, including every ordinary and code edge.
function layout({ mission, assignments }: Inspected) {
  const sorted = [...assignments].sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0))
  const positions = new Map(sorted.map((t, i) => [t.id, i]))
  const names = new Set<string>()
  const shape = new Map<string, string>()
  if (!text(mission.goal) || !layers(assignments)) return
  const source = validateMissionSource(mission.source, mission.steps)
  for (const t of assignments) {
    if (
      !text(t.title) ||
      typeof t.context !== 'string' ||
      typeof t.expected !== 'string' ||
      t.decisionRefs?.length ||
      t.evidence ||
      t.handoff
    )
      return
    const label = t.title
      .normalize('NFKC')
      .replace(/\p{Cf}/gu, '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase()
    if (!label || names.has(label)) return
    names.add(label)
    const deps = t.deps
    const code = t.codeDeps ?? []
    if (
      new Set(deps).size !== deps.length ||
      new Set(code).size !== code.length ||
      code.some((id) => !deps.includes(id))
    )
      return
    const issue = githubRef(t.github)
    const origin = source && source.stepId === t.step ? source.github : undefined
    if (issue?.repo !== origin?.repo || issue?.number !== origin?.number || issue?.kind !== origin?.kind)
      return
    const edges = (ids: string[]) => ids.map((id) => positions.get(id)).sort()
    shape.set(
      t.title,
      JSON.stringify({
        deps: edges(deps),
        code: edges(code),
        issue,
        review: !!t.review,
        delegation: [t.delegation?.mode, t.delegation?.limit],
      }),
    )
  }
  return shape
}

function matchingLayout(a: Inspected, b: Inspected) {
  if (a.mission.goal !== b.mission.goal || a.assignments.length !== b.assignments.length) return false
  try {
    const left = layout(a),
      right = layout(b)
    if (!left || !right) return false
    const titles = new Map(b.assignments.map((t) => [t.title, t]))
    return a.assignments.every((t) => {
      const other = titles.get(t.title)
      return (
        other &&
        left.get(t.title) === right.get(t.title) &&
        t.context === other.context &&
        t.expected === other.expected &&
        t.files === other.files
      )
    })
  } catch {
    // An unverified source must never authorize matching by title.
    return false
  }
}

function recordedResult(t: Task) {
  if (text(t.result) && t.result.trim() !== 'Turn completed.') return t.result
}

function compareStages(a: Inspected, b: Inspected) {
  if (!matchingLayout(a, b)) return
  const titles = new Map(b.view.rows.map((s) => [s.title, s]))
  return a.view.rows.map((current) => {
    const other = titles.get(current.title)!
    const left = a.assignments[current.number - 1],
      right = b.assignments[other.number - 1]
    const changes: string[] = []
    if (
      current.causes.join() !== other.causes.join() ||
      (current.causes.length && current.direct !== other.direct)
    )
      changes.push('Blockers differ')
    const lastLeft = left.checkRuns?.at(-1),
      lastRight = right.checkRuns?.at(-1)
    if (
      current.check?.label !== other.check?.label ||
      !!left.requireCheck !== !!right.requireCheck ||
      lastLeft?.source !== lastRight?.source ||
      lastLeft?.name !== lastRight?.name
    )
      changes.push('Checks differ')
    if (left.status !== right.status) changes.push('Status differs')
    if (left.worker !== right.worker) changes.push('Owner changed')
    if (left.status === 'completed' && right.status === 'completed') {
      const x = recordedResult(left),
        y = recordedResult(right)
      if (x !== y)
        changes.push(
          x && y ? 'Result text differs' : x ? 'Result only in this run' : 'Result only in other run',
        )
    }
    return { current, other, changes }
  })
}

export function compareMissions(p: MissionProject, focus: RunRef, reference: RunRef) {
  if (
    !text(p.id) ||
    p.id !== focus.project ||
    p.id !== reference.project ||
    focus.mission === reference.mission
  )
    return
  const runs = uniqueById(p.missions ?? [])
  const a = runs.find((m) => m.id === focus.mission)
  const b = runs.find((m) => m.id === reference.mission)
  if (!a || !b) return
  const inspect = inspectRuns(p)
  const current = inspect(a),
    other = inspect(b)
  return {
    current: current?.view,
    other: other?.view,
    pairs: current && other ? compareStages(current, other) : undefined,
  }
}
