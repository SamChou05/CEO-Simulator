import { assignmentVersion } from '../assignment-version.mjs'
import { checkSourceTuple, taskEvidence } from '../evidence.mjs'
import { requestDigest } from '../request-digest.mjs'
import { check, required } from '../validation.mjs'
import { reviewCheckRepair } from './repair.mjs'

const stale = 'The failed check, assignment or agent changed. Reopen the task and review its latest check.'
const fixed = 'Keep the original check, agent, review and delegation settings on this repair.'
const conflict = 'This request key belongs to a different action. Review the repair and try again.'
const fields = new Set([
  'type',
  'project',
  'key',
  'worker',
  'title',
  'expected',
  'context',
  'review',
  'evidence',
  'expectedCheckRepair',
])

export const isCheckRepair = (a) =>
  a.type === 'task' && (a.expectedCheckRepair !== undefined || a.evidence?.kind === 'check')

// Carry the same intent through asynchronous checkout verification and durable
// receipt replay. Never let a different submission confirm a previous repair.
export function checkRepairReplay(a, receipt) {
  if (receipt.repairRequest || isCheckRepair(a) || (a.type === 'editTask' && a.evidence?.kind === 'check'))
    check(receipt.repairRequest === requestDigest(a), conflict)
}

function sameEvidence(saved, input) {
  if (input?.kind !== 'check' || input.edited !== false || input.text !== saved.text) return false
  const parts = checkSourceTuple(input.source)
  return checkSourceTuple(saved.source).every((value, i) => value === parts[i])
}

// Check before interrupting a running task for a move. Goal and context
// edits can keep the original reference after a later check supersedes it.
export function checkRepairUpdate(task, next, a) {
  check(a.expectedCheckRepair === undefined, fixed)
  const saved = task.evidence
  if (saved?.kind !== 'check') return check(a.evidence?.kind !== 'check', fixed)
  check(a.type !== 'reassign', fixed)
  if (a.type !== 'editTask') return
  check(
    task.worker === saved.source.worker &&
      a.worker === task.worker &&
      next?.id === task.worker &&
      (a.review === undefined || a.review === true) &&
      a.delegation === undefined &&
      (a.evidence === undefined || sameEvidence(saved, taskEvidence(a.evidence))),
    fixed,
  )
}

function current(c, p, a, evidence) {
  const source = p.tasks.find((t) => t.id === evidence.source.task)
  const review = source && reviewCheckRepair(p, source, assignmentVersion(source))
  check(
    review &&
      review.expectedCheckRepair === a.expectedCheckRepair &&
      sameEvidence(review.evidence, evidence) &&
      review.recipient.id === a.worker &&
      !c.archiving.has(review.recipient),
    stale,
  )
  check(!review.prior, 'This check already has a repair. Open that assignment or review a new check.')
  return review
}

export async function createCheckRepair(c, p, request) {
  const a = structuredClone(request)
  check(a.review === true && Object.keys(a).every((key) => fields.has(key)), fixed)
  required(a.title, 'Goal')
  required(a.expected, 'Expected result')
  check(a.context === undefined || typeof a.context === 'string', 'Context must be text.')
  const evidence = taskEvidence(a.evidence)
  check(evidence?.kind === 'check', stale)
  const { run } = current(c, p, a, evidence)
  const cwd = run.cwd

  // Re-read Git and the manifest only. This never issues an approval or
  // launches the failed command. A new run or competing repair can win here.
  check(
    await c.checks.matches(p, run).catch(() => false),
    'The checkout or check definition changed or cannot be verified. Review and run a fresh check.',
  )
  const review = current(c, p, a, evidence)
  check(review.run.cwd === cwd, stale)
  return c.createTask(p, a, review.evidence)
}
