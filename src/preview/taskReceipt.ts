import type { Attempt, Issue, Panel, Project, Task } from '../types'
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
  review?: { id: string; at: number }
  cwd?: string
  branch?: string
  revision?: string
  dirty?: boolean
}

// Carry the selected attempt and check version across lazy Preview mounting.
// Null keeps an unverified observation local to the check.
export type ReviewPreview = Panel & { reviewTarget?: TaskReceipt | null; reviewedEdit?: number }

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
    review,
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
    (review !== undefined &&
      (!review || !bounded(review.id) || !Number.isSafeInteger(review.at) || review.at < 1)) ||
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
    ...(review && { review: { id: review.id, at: review.at } }),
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

// A finished turn stays blocked while its result awaits a decision. The
// review has no attempt ID, so only compare with the last recorded attempt
// of the same task, never a previous success or a result-text lookup.
function matchesReview(issue: Issue, task: Task, last: Attempt) {
  const end = last.endedAt
  return (
    issue.kind === 'review' &&
    !issue.proposalId &&
    issue.task === task.id &&
    issue.worker === task.worker &&
    typeof issue.result === 'string' &&
    !!issue.result.trim() &&
    issue.result === task.result &&
    (issue.turn === undefined || issue.turn === last.turn) &&
    end !== undefined &&
    Number.isSafeInteger(end) &&
    end > 0 &&
    end >= last.startedAt &&
    (last.recoveredAt === undefined ||
      (Number.isSafeInteger(last.recoveredAt) && last.recoveredAt >= end && last.recoveredAt <= issue.at)) &&
    end <= issue.at
  )
}

function openReviews(p: Project, task: Task) {
  return (p.issues ?? []).filter((i) => i.task === task.id && i.kind === 'review' && !i.closed)
}

function pendingReview(p: Project, task: Task, last: Attempt) {
  const reviews = openReviews(p, task)
  if (reviews.length !== 1) return
  const [issue] = reviews
  if (unique(p.issues, issue.id) !== issue || issue.acceptance || !matchesReview(issue, task, last)) return
  return { id: issue.id, at: issue.at }
}

// Check identity before diagnosing checkout drift. A new assignment's
// branch tells us nothing about the attempt the user reviewed.
export function resolveRetest(
  p: Project,
  check: ReproCheck,
  held?: TaskReceipt,
): { receipt?: TaskReceipt; conflict?: string } | undefined {
  if (p.demo || !check.taskId) return
  const task = unique(p.tasks, check.taskId)
  if (!task || task.planOnly || task.proposal) return
  const owner = unique(p.workers, task.worker)
  if (!owner || owner.run?.task === task.id) return
  // Looking back for an older success could attach a pass to a retry.
  const attempts = task.attempts
  if (!Array.isArray(attempts)) return
  const last = attempts.at(-1)
  if (!last || unique(attempts, last.id) !== last || last.status !== 'completed' || last.worker !== owner.id)
    return
  const review = task.status === 'blocked' ? pendingReview(p, task, last) : undefined
  if (task.status === 'completed' && openReviews(p, task).length) return
  if (task.status !== 'completed' && !review) return
  const after = last.after?.error ? undefined : last.after
  const receipt = parseTaskReceipt({
    project: p.id,
    check: check.id,
    definition: checkDefinition(check),
    task: task.id,
    assignmentVersion: task.assignmentVersion,
    worker: owner.id,
    attempt: last.id,
    turn: last.turn,
    review,
    cwd: last.cwd,
    branch: after?.branch,
    revision: after?.revision,
    dirty: after?.dirty,
  })
  if (!receipt || (held && JSON.stringify(receipt) !== JSON.stringify(held))) return
  const checkout = owner.cwd || p.cwd
  if (receipt.cwd && receipt.cwd !== checkout)
    return {
      conflict: `Attempt checkout “${receipt.cwd}”. Agent checkout ${checkout ? '“' + checkout + '”' : 'unavailable'}.`,
    }
  // Dispatch refreshes these labels independently of the end-of-turn Git
  // observation. A conflict is a reason to withhold attribution, not evidence
  // of which branch or server is live.
  const branch = checkout === p.cwd ? p.branch : owner.branch
  if (receipt.cwd && receipt.branch && branch && receipt.branch !== branch)
    return { conflict: `Attempt branch “${receipt.branch}”. Relay’s last checkout label was “${branch}”.` }
  return { receipt }
}

export function captureTaskReceipt(p: Project, check: ReproCheck) {
  return resolveRetest(p, check)?.receipt
}

export function currentTaskReceipt(p: Project, check: ReproCheck, receipt?: TaskReceipt): boolean {
  const saved = parseTaskReceipt(receipt)
  return !!saved && !!resolveRetest(p, check, saved)?.receipt
}

export function taskReceiptState(
  p: Project,
  check: ReproCheck,
  receipt?: TaskReceipt,
): 'current' | 'historical' | 'unlinked' {
  if (!receipt && !check.taskId && !check.earlierTaskIds?.length) return 'unlinked'
  const task = receipt && unique(p.tasks, receipt.task)
  const last = Array.isArray(task?.attempts) ? task.attempts.at(-1) : undefined
  // Dates can rule out a match, never establish one. A recovered turn's
  // original end time can predate the recovery that made it reviewable.
  const observed = check.result?.at
  if (
    observed !== undefined &&
    [last?.startedAt, last?.endedAt, last?.recoveredAt, receipt?.review?.at].some(
      (time) => time !== undefined && time > observed,
    )
  )
    return 'historical'
  // A closed review invalidates any in-flight consent. An already saved
  // verdict can still match the exact attempt the server accepted.
  if (task && task.status === 'completed' && receipt?.review) {
    const { review, ...run } = receipt
    const issue = unique(p.issues ?? [], review.id)
    if (
      issue?.closed === 'Accept result' &&
      issue.at === review.at &&
      last &&
      matchesReview(issue, task, last) &&
      issue.acceptance?.attempt === run.attempt &&
      (issue.acceptance.at === undefined ||
        (Number.isSafeInteger(issue.acceptance.at) &&
          check.result &&
          check.result.at <= issue.acceptance.at)) &&
      (!issue.acceptance.revision || issue.acceptance.revision === run.revision) &&
      currentTaskReceipt(p, check, run)
    )
      return 'current'
  }
  return currentTaskReceipt(p, check, receipt) ? 'current' : 'historical'
}
