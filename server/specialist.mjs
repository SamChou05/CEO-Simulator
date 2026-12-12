import { assignmentVersion } from './assignment-version.mjs'
import { identifier } from './attempt-evidence.mjs'
import { missionVersion } from './missions/authority.mjs'
import { normalizePlan } from './missions/index.mjs'
import { checkReview } from './project-notes.mjs'
import { registerWorker, replaySpecialist, specialistRequest } from './profile-write.mjs'
import { requestDigest } from './request-digest.mjs'
import { turnAuthority } from './turn-settings.mjs'
import { check } from './validation.mjs'
import { validateWorkerAccount, workerFields } from './worker-profiles.mjs'

const pending = new WeakMap()
const fields = new Set([
  'type',
  'key',
  'project',
  'specialistFor',
  'name',
  'role',
  'instructions',
  'skin',
  'lead',
  'expectedLeadId',
  'receiveDelegation',
  'model',
  'effort',
  'isolated',
  'accountId',
])
const stale = 'The proposed specialist or planning review changed. Reopen the proposal.'
const conflict = 'A specialist already exists for this proposal. Review the existing agent before continuing.'

function validateRequest(p, a) {
  const ref = a.specialistFor
  check(
    !p.demo &&
      a.type === 'worker' &&
      a.project === p.id &&
      identifier(a.key) &&
      Object.keys(a).every((key) => fields.has(key)) &&
      (a.lead === undefined || a.lead === false) &&
      (a.isolated === undefined || typeof a.isolated === 'boolean'),
    'Create a new non-lead specialist from the proposal without importing or forking.',
  )
  check(
    ref &&
      typeof ref === 'object' &&
      !Array.isArray(ref) &&
      Object.keys(ref).length === 3 &&
      [ref.task, ref.proposal, ref.stage].every(identifier),
    stale,
  )
}

function one(rows) {
  check(rows.length === 1, stale)
  return rows[0]
}

// Bind registration to the saved plan. The developer may edit every
// profile field without changing the proposal or its fallback owners.
function review(c, p, a) {
  const ref = a.specialistFor
  check(c.projects.includes(p) && !p.demo && !c.runtimeWrites.hold(p), stale)
  const task = one(p.tasks.filter((t) => t.id === ref.task))
  const plan = task.proposal
  const issue = one(p.issues.filter((i) => i.task === task.id && i.kind === 'review' && !i.closed))
  check(
    task.planOnly === true &&
      !task.parent &&
      task.status === 'blocked' &&
      plan?.id === ref.proposal &&
      !plan.declinedAt &&
      !plan.mission &&
      plan.worker === task.worker &&
      issue.proposalId === plan.id &&
      issue.worker === task.worker,
    stale,
  )
  const attempt = task.attempts?.at(-1)
  check(
    identifier(plan.attempt) &&
      attempt?.id === plan.attempt &&
      attempt.worker === task.worker &&
      attempt.status === 'completed' &&
      attempt.planning === true &&
      identifier(attempt.turn) &&
      task.attempts.filter((row) => row.id === attempt.id).length === 1,
    stale,
  )
  checkReview(p, task)
  const suggestion = plan.specialist
  check(
    suggestion?.stage === ref.stage &&
      Object.keys(suggestion).length === 5 &&
      [suggestion.name, suggestion.role, suggestion.reason].every((s) => typeof s === 'string' && s.trim()) &&
      typeof suggestion.instructions === 'string',
    stale,
  )
  const { steps } = normalizePlan(plan)
  check(
    steps.some((step) => step.id === ref.stage) &&
      steps.every((step, i) => step.worker === plan.steps[i].worker),
    stale,
  )
  const active = (id) => {
    const worker = one(p.workers.filter((w) => w.id === id))
    check(!worker.archived && !c.archiving.has(worker), stale)
    return worker
  }
  const lead = active(task.worker)
  check(lead.lead && !lead.run, stale)
  const catalog = c.modelCatalog()
  const owners = [...new Set([lead.id, ...steps.map((step) => step.worker)])]
  const accountId = validateWorkerAccount(c, p, a)
  const worker = workerFields(p, a, c.modelCatalog({ accountId }))
  return requestDigest([
    assignmentVersion(task),
    plan,
    issue.id,
    // A change of lead during checkout preparation invalidates the review
    // even if another editor subsequently restores the same agent.
    lead.profileRevision ?? 0,
    attempt.turn,
    owners.map((id) => missionVersion(p, active(id), catalog)),
    p.cwd,
    p.branch,
    a.isolated ?? p.isolated,
    c.connectionFor({ accountId }),
    turnAuthority(p, { ...worker, accountId }, catalog),
  ])
}

export async function addSpecialist(c, p, request, prepare) {
  const a = structuredClone(request)
  validateRequest(p, a)
  const ref = a.specialistFor
  const hash = specialistRequest(a)
  const key = JSON.stringify([ref.task, ref.proposal])
  const matches = () =>
    p.workers.filter((w) => w.specialistFor?.task === ref.task && w.specialistFor.proposal === ref.proposal)
  // Edited and archived workers still own their original approval. Consult
  // its durable receipt before requiring the proposal to still be open.
  const prior = matches()
  if (prior.length) {
    const [worker] = prior
    const receipt = p.calls['action:' + worker.id]
    check(prior.length === 1 && receipt?.result === worker.id && receipt.specialistRequest === hash, conflict)
    return replaySpecialist(c, p, a, worker.id)
  }
  const reservations = pending.get(p) ?? new Map()
  const other = reservations.get(key)
  if (other) {
    check(
      other.run && other.hash === hash,
      'Another tab is preparing a specialist for this proposal. Review that agent first.',
    )
    return replaySpecialist(c, p, a, await other.run)
  }
  const reviewed = review(c, p, a)
  check(!c.preparing.get(p)?.has(a.name.trim().toLowerCase()), 'This worktree is already being prepared')
  const isolated = a.isolated ?? p.isolated
  const register = (worktree) => {
    if (isolated) check(worktree?.cwd && worktree.branch && review(c, p, a) === reviewed, stale)
    check(!matches().length, conflict)
    // Approving a mission stage alone does not authorize other work from the lead.
    const extra = { ...worktree, specialistFor: ref, receiveDelegation: a.receiveDelegation === true }
    return registerWorker(c, p, a, extra, !!worktree).id
  }
  if (!isolated) return register()
  const reservation = { hash }
  pending.set(p, reservations)
  reservations.set(key, reservation)
  try {
    reservation.run = prepare(c, p, a, register)
    return await reservation.run
  } finally {
    reservations.delete(key)
    if (!reservations.size) pending.delete(p)
  }
}
