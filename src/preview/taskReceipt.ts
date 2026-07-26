import type { Project } from '../types'
import type { ReproCheck } from './repro'

// Describes the assignment a person confirmed they exercised. A loopback
// address cannot attest to which build served the page.
export type TaskReceipt = {
  project: string
  check: string
  definition: string
  task: string
  assignmentVersion: string
  worker: string
  attempt: string
  turn: string
  cwd?: string
  branch?: string
  revision?: string
  dirty?: boolean
}

// Narrow change detector for this browser's checklist. Hash the canonical
// UTF-16 tuple so the receipt never duplicates URLs, steps or observations.
export function checkDefinition({ annotation, steps, expected, actual }: ReproCheck): string {
  const { url, viewport, rect, note } = annotation
  const data = JSON.stringify([
    url,
    viewport.width,
    viewport.height,
    rect.x,
    rect.y,
    rect.width,
    rect.height,
    note,
    steps ?? note,
    expected,
    actual,
  ])
  let hash = 0xcbf29ce484222325n
  for (let i = 0; i < data.length; i++)
    hash = BigInt.asUintN(64, (hash ^ BigInt(data.charCodeAt(i))) * 0x100000001b3n)
  return hash.toString(16).padStart(16, '0')
}

function bounded(value: unknown, max = 256): value is string {
  return typeof value === 'string' && value.length <= max && !!value.trim() && !/[\x00-\x1f\x7f]/.test(value)
}

// Always rebuild in the same order. Stored JSON may have extra properties or
// different key ordering, and a malformed receipt must never erase the result.
export function parseTaskReceipt(value: unknown): TaskReceipt | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const {
    project,
    check,
    definition,
    task,
    assignmentVersion,
    worker,
    attempt,
    turn,
    cwd,
    branch,
    revision,
    dirty,
  } = value as Partial<TaskReceipt>
  if (
    !bounded(project) ||
    !bounded(check, 128) ||
    !bounded(task, 128) ||
    !bounded(assignmentVersion) ||
    !bounded(worker) ||
    !bounded(attempt) ||
    !bounded(turn) ||
    typeof definition !== 'string' ||
    !/^[a-f0-9]{16}$/.test(definition) ||
    (cwd !== undefined && !bounded(cwd, 4096)) ||
    (branch !== undefined && !bounded(branch, 1024)) ||
    (revision !== undefined && !bounded(revision, 128)) ||
    (dirty !== undefined && typeof dirty !== 'boolean')
  )
    return
  return {
    project,
    check,
    definition,
    task,
    assignmentVersion,
    worker,
    attempt,
    turn,
    ...(cwd !== undefined && { cwd }),
    ...(branch !== undefined && { branch }),
    ...(revision !== undefined && { revision }),
    ...(dirty !== undefined && { dirty }),
  }
}

export function unique<T extends { id: string }>(rows: T[], id?: string) {
  if (!id) return
  const matches = rows.filter((row) => row.id === id)
  return matches.length === 1 ? matches[0] : undefined
}

export function recordedRun(p: Project, check: ReproCheck) {
  const run = check.result?.receipt
  if (run?.project === p.id && run.check === check.id && run.definition === checkDefinition(check)) return run
}

// Older checklists can still identify the observed task through its receipt.
export function earlierTasks(p: Project, check: ReproCheck) {
  const ids = new Set(check.earlierTaskIds)
  const run = recordedRun(p, check)
  if (run && run.task !== check.taskId) ids.add(run.task)
  return [...ids]
}

export function captureTaskReceipt(p: Project, check: ReproCheck): TaskReceipt | undefined {
  if (p.demo || !check.taskId) return
  const task = unique(p.tasks, check.taskId)
  if (!task || task.status !== 'completed' || task.planOnly || task.proposal) return
  const owner = unique(p.workers, task.worker)
  if (!owner || owner.run?.task === task.id) return
  // Looking back for an older success could attach a pass to a retry.
  const attempts = task.attempts
  if (!Array.isArray(attempts)) return
  const last = attempts.at(-1)
  if (!last || unique(attempts, last.id) !== last || last.status !== 'completed' || last.worker !== owner.id)
    return
  const checkout = owner.cwd || p.cwd
  if (last.cwd && checkout && last.cwd !== checkout) return
  const after = last.after?.error ? undefined : last.after
  return parseTaskReceipt({
    project: p.id,
    check: check.id,
    definition: checkDefinition(check),
    task: task.id,
    assignmentVersion: task.assignmentVersion,
    worker: owner.id,
    attempt: last.id,
    turn: last.turn,
    cwd: last.cwd,
    branch: after?.branch,
    revision: after?.revision,
    dirty: after?.dirty,
  })
}

export function currentTaskReceipt(p: Project, check: ReproCheck, receipt?: TaskReceipt): boolean {
  const saved = parseTaskReceipt(receipt)
  return !!saved && JSON.stringify(saved) === JSON.stringify(captureTaskReceipt(p, check))
}

export function taskReceiptState(
  p: Project,
  check: ReproCheck,
  receipt?: TaskReceipt,
): 'current' | 'historical' | 'unlinked' {
  if (!receipt && !check.taskId && !check.earlierTaskIds?.length) return 'unlinked'
  return currentTaskReceipt(p, check, receipt) ? 'current' : 'historical'
}
