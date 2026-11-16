import { createHash, randomUUID } from 'node:crypto'
import { queueAccountMismatch } from '../accounts/handles.mjs'
import { assignmentVersion, checkAssignmentVersion } from '../assignment-version.mjs'
import { decisionRefs } from '../decision-gates.mjs'
import { reviewMissionSource, validateMissionSource } from '../github/mission-source.mjs'
import { checkReview } from '../project-notes.mjs'
import { accountChangedNotice } from '../worker-profiles.mjs'
import { checkMissionOwners } from './authority.mjs'
import { actionFields, fields, readScheduleReview, settleSchedule, uuid } from './schedule-review.mjs'

function check(ok, message) {
  if (!ok) throw new Error(message)
}

function identifier(value, label) {
  check(typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value), 'Invalid ' + label + ' ID')
  return value
}

function text(value, label, optional = false) {
  if (optional && value === undefined) return ''
  check(
    typeof value === 'string' && (optional || value.trim()),
    label + ' must be ' + (optional ? 'text' : 'nonempty text'),
  )
  return value.trim()
}

function references(values, label) {
  check(Array.isArray(values), label + ' must be a list of step IDs')
  check(values.length < 50, label + ' cannot contain more than 49 steps')
  const keys = Array.from(values, (key) => identifier(key, 'dependency'))
  check(new Set(keys).size === keys.length, 'Duplicate ' + label)
  return keys
}

function readStep(step, index) {
  const label = 'Step ' + (index + 1)
  check(step && typeof step === 'object' && !Array.isArray(step), label + ' must be an object')
  check(
    step.decisionRefs === undefined && step.expectedDecisionRefs === undefined,
    label + ' cannot require decisions separately. Choose decisions for the entire mission.',
  )
  check(
    step.turnCeiling === undefined,
    label + ' cannot set an assignment ceiling. Choose a turn limit for the mission.',
  )
  check(
    step.completionUpdate === undefined,
    label + ' cannot override completion updates. Use a standalone assignment.',
  )
  check(
    step.delegation === undefined &&
      step.expectedDelegates === undefined &&
      step.checkAfterDelegation === undefined,
    label + ' cannot set automatic delegation. Use a standalone lead assignment.',
  )
  check(
    step.handoff === undefined && step.evidence?.kind !== 'result',
    'Share a result from its completed source task.',
  )
  check(
    step.evidence?.kind !== 'check' && step.expectedCheckRepair === undefined,
    'Assign a repair from the failed check on the original task.',
  )
  const deps = references(step.deps, label + ' dependencies')
  const codeDeps = references(step.codeDeps === undefined ? [] : step.codeDeps, label + ' code dependencies')
  check(
    codeDeps.every((id) => deps.includes(id)),
    label + ' code dependencies must be prerequisites',
  )
  check(step.review === undefined || typeof step.review === 'boolean', label + ' review must be a boolean')
  return {
    id: identifier(step.id, 'step'),
    title: text(step.title, label + ' goal'),
    worker: text(step.worker, label + ' owner'),
    context: text(step.context, label + ' context', true),
    files: text(step.files, label + ' file scope', true),
    expected: text(step.expected, label + ' success criteria', true),
    review: step.review,
    deps,
    codeDeps,
  }
}

function dependencyOrder(steps) {
  const pending = new Map(steps.map((s) => [s.id, s]))
  check(pending.size === steps.length, 'Duplicate step ID')
  for (const step of steps) {
    check(
      step.deps.every((key) => pending.has(key)),
      'Unknown dependency for “' + step.title + '”',
    )
  }
  const order = []
  while (pending.size) {
    const next = steps.find((s) => pending.has(s.id) && s.deps.every((key) => !pending.has(key)))
    check(next, 'Mission steps cannot have circular dependencies')
    pending.delete(next.id)
    order.push(next)
  }
  return order
}

// Keep the same normalized property order for previously saved mission digests.
export function normalizePlan(plan) {
  const goal = text(plan.goal, 'Mission goal')
  check(goal.length <= 4000, 'Mission goal must be 4000 characters or fewer')
  check(
    Array.isArray(plan.steps) && plan.steps.length >= 1 && plan.steps.length <= 50,
    'Choose 1 to 50 mission steps',
  )
  const steps = Array.from(plan.steps, readStep)
  return { goal, steps, order: dependencyOrder(steps) }
}

function proposalSource(p, a) {
  if (a.proposal === undefined) return {}
  const ref = a.proposal
  check(
    (a.project === undefined || a.project === p.id) &&
      ref &&
      typeof ref === 'object' &&
      !Array.isArray(ref) &&
      Object.keys(ref).length === 2 &&
      Object.hasOwn(ref, 'task') &&
      Object.hasOwn(ref, 'id') &&
      typeof ref.task === 'string' &&
      ref.task.trim(),
    'Choose a proposal from this project.',
  )
  return { proposal: { task: ref.task, id: identifier(ref.id, 'proposal') } }
}

function pendingProposal(p, source, coordinator) {
  const tasks = p.tasks.filter((t) => t.id === source.task)
  const task = tasks[0]
  const original = task?.proposal
  const reviews = p.issues.filter((i) => !i.closed && i.task === source.task && i.kind === 'review')
  const review = reviews[0]
  check(
    tasks.length === 1 &&
      task.planOnly === true &&
      task.status === 'blocked' &&
      original?.id === source.id &&
      !original.mission &&
      !original.declinedAt &&
      original.worker === task.worker &&
      reviews.length === 1 &&
      review.worker === task.worker &&
      review.proposalId === source.id,
    'This proposal changed or is no longer awaiting review.',
  )
  const owners = p.workers.filter((w) => w.id === task.worker)
  check(owners.length === 1, 'The proposal owner is unavailable.')
  coordinator.pick({ ...p, workers: owners }, task.worker)
  check(!owners[0].run, 'The planning turn is still active.')
  const latest = task.attempts?.at(-1)
  if (latest)
    check(
      latest.id === original.attempt && latest.worker === task.worker,
      'The planning attempt changed. Reopen the proposal.',
    )
  return { task, original, review }
}

// Keep createTask's validation and defaults, but isolate its immediate log and pump.
// Only steps in this batch can be prerequisites, so no existing tasks are needed.
function stage(p, mission, order, coordinator, log) {
  // The full linked work was reviewed before staging. Existing runs without
  // their tasks would otherwise look like unavailable stages in this draft.
  const draft = { ...p, tasks: [], missions: [] }
  const events = []
  const batch = {
    createTask: coordinator.createTask,
    pick(project, worker) {
      // pick accepts names too. Never let a name shadow a saved worker ID.
      const workers = project.workers.filter((w) => w.id === worker)
      check(workers.length === 1, 'Choose an active thread')
      const owner = coordinator.pick({ ...project, workers }, worker)
      // Offline owners can queue. A known identity conflict must not consume
      // a proposal or schedule review, even for a later dependent stage.
      if (!project.demo) {
        check(
          !queueAccountMismatch(coordinator.client, owner),
          'This agent’s provider or thread account changed. Review the connection before launching.',
        )
        check(!coordinator.transport(owner).accountChanged, accountChangedNotice)
      }
      return owner
    },
    log(_project, worker, kind, text, ref, detail) {
      if (log) return log(worker, kind, text, ref, detail)
      events.push({ id: randomUUID(), at: Date.now(), worker, kind, text, ref, detail })
    },
    pump() {},
  }
  const tasksByStep = new Map(mission.steps.map((s) => [s.id, s.task]))
  const taskId = (id) => tasksByStep.get(id)
  for (const step of order) {
    const github = mission.source?.stepId === step.id ? mission.source.github : undefined
    batch.createTask(draft, {
      ...step,
      ...(github && {
        github,
        evidence: {
          kind: 'github',
          text: `https://github.com/${github.repo}/${github.kind === 'issue' ? 'issues' : 'pull'}/${github.number}`,
          edited: false,
        },
      }),
      key: taskId(step.id),
      decisionRefs: mission.decisionRefs,
      context: ['Mission: ' + mission.goal, step.context].filter(Boolean).join('\n\n'),
      deps: step.deps.map(taskId),
      codeDeps: step.codeDeps.map(taskId),
    })
    Object.assign(draft.tasks.at(-1), { mission: mission.id, step: step.id })
  }
  batch.log(draft, null, 'mission', 'Launched mission “' + mission.goal + '”', mission.id)
  return { tasks: draft.tasks, events }
}

function missionRecord(id, goal, steps, options = {}, review) {
  const digest = createHash('sha256')
    .update(JSON.stringify({ goal, steps, ...options, review }))
    .digest('hex')
  return {
    id,
    goal,
    ...options,
    digest,
    at: Date.now(),
    steps: steps.map((s) => ({ id: s.id, task: 'mission:' + id + ':' + s.id })),
  }
}

// The first-prompt queue transaction owns the new workers, tasks, history
// and receipt together. Keep its request key on the initial assignment so
// a browser can recover that assignment even if the response is lost.
export function stageFirstMission(p, coordinator, plan, key, log) {
  const { goal, steps, order } = normalizePlan(plan)
  const mission = missionRecord(randomUUID(), goal, steps)
  mission.steps[0].task = key
  const { tasks } = stage(p, mission, order, coordinator, log)
  p.missions = [mission, ...(p.missions || [])]
  p.tasks.push(...tasks)
}

export function launchMission(p, a, coordinator) {
  // Even if the editor drops the review envelope, a scheduled draft must
  // never fall through to an ordinary, unguarded mission launch.
  check(
    !(typeof a?.missionId === 'string' && a.missionId.startsWith('scheduled_')) &&
      !['schedule', 'scheduleId', 'templateId', 'approval', 'fingerprint'].some((key) =>
        Object.hasOwn(a ?? {}, key),
      ),
    'Launch this scheduled mission from its pending review.',
  )
  return launch(p, a, coordinator)
}

export function launchScheduledMission(p, a, coordinator, calls = p.calls) {
  check(a.type === 'launchScheduledMission', 'Use the scheduled review to launch this mission.')
  actionFields(p, a, ['missionId', 'goal', 'steps', 'turnLimit', 'schedule'])
  check(
    typeof a.missionId === 'string' &&
      a.missionId.startsWith('scheduled_') &&
      uuid(a.missionId.slice('scheduled_'.length)),
    'Choose a new scheduled mission ID.',
  )
  const review = readScheduleReview(a.schedule)
  return launch(p, a, coordinator, { review, calls })
}

// Canonicalize the reviewed IDs for the receipt without consulting mutable
// notes. A retry must still find its original run after a decision changes.
function missionDecisions(p, a, origin) {
  if (a.decisionRefs === undefined) return {}
  check(Array.isArray(a.decisionRefs), 'Decision prerequisites must be a list.')
  if (!a.decisionRefs.length) return {}
  check(
    !p.demo &&
      !origin.source &&
      !origin.proposal &&
      !origin.schedule &&
      (a.project === undefined || a.project === p.id),
    'Choose required decisions only for an ordinary manual mission in this project.',
  )
  const refs = Array.from(a.decisionRefs, (pin) => {
    check(
      pin &&
        typeof pin === 'object' &&
        !Array.isArray(pin) &&
        Object.keys(pin).length === 2 &&
        Object.hasOwn(pin, 'id') &&
        Object.hasOwn(pin, 'revision'),
      'Supply only a decision ID and its exact revision.',
    )
    return { id: pin.id, revision: pin.revision }
  })
  return { decisionRefs: refs }
}

function launch(p, a, coordinator, scheduled) {
  const id = identifier(a?.missionId, 'mission')
  const { goal, steps, order } = normalizePlan(a)
  const { turnLimit = 0 } = a
  check(
    Number.isSafeInteger(turnLimit) && turnLimit >= 0 && turnLimit <= 1_000_000,
    'Mission turn limit must be a whole number from 0 to 1,000,000',
  )
  const source = validateMissionSource(a.source, steps)
  if (source) {
    check(a.proposal === undefined, 'A GitHub mission cannot also launch a proposal.')
    check(a.project === undefined || a.project === p.id, 'Choose a GitHub item from this project.')
  }
  const origin = source ? { source } : proposalSource(p, a)
  if (scheduled) {
    for (const step of a.steps) {
      fields(step, ['id', 'worker', 'title', 'files', 'context', 'expected', 'review', 'deps', 'codeDeps'])
      check(step.worker === step.worker.trim(), 'Choose a current agent by ID.')
    }
    const { id, revision, first, through } = scheduled.review
    origin.schedule = { id, revision, first, through }
  }

  // Omit unset options to preserve legacy receipts. Compare the original
  // launch plan even if Usage has since increased the live limit.
  const options = { ...(turnLimit && { turnLimit }), ...missionDecisions(p, a, origin) }
  const mission = missionRecord(id, goal, steps, { ...options, ...origin }, scheduled?.review)
  const prior = p.missions?.find((m) => m.id === id)
  if (prior) {
    check(prior.digest === mission.digest, 'This mission ID has already been used for a different plan')
    return id
  }
  // The launch itself changes the reviewed scope. Check new work only, against
  // the full project before stage() creates its isolated task list.
  if (source)
    check(
      a.expectedGitHub === reviewMissionSource(p, source, assignmentVersion).scope,
      'Linked work changed. Review GitHub tasks and missions before launching.',
    )
  const pending = origin.proposal && pendingProposal(p, origin.proposal, coordinator)
  if (pending) {
    // A confirmation in another tab can change the assignment without
    // replacing the proposal. Check only new launches, after receipt replay.
    checkAssignmentVersion(pending.task, a)
    checkReview(p, pending.task)
  }
  if (options.decisionRefs) decisionRefs(p, options.decisionRefs)
  if (!scheduled) checkMissionOwners(p, steps, a.expectedOwners, coordinator)
  const keys = new Set(mission.steps.map((s) => s.task))
  check(!p.tasks.some((t) => keys.has(t.id)), 'A mission task already exists')
  const { tasks, events } = stage(p, mission, order, coordinator)
  if (pending) {
    const original = normalizePlan(pending.original)
    mission.proposalEdited =
      goal !== original.goal || JSON.stringify(steps) !== JSON.stringify(original.steps)
  }
  const settlement = scheduled && {
    missionSchedules: settleSchedule(p, scheduled.review, coordinator, steps),
    calls: scheduled.calls,
  }
  commit(p, coordinator, { pending, mission, tasks, events, settlement })
  return id
}

// Declining cannot authorize work, including when a decision has changed.
export function declineProposal(p, a, coordinator) {
  const { proposal } = proposalSource(p, { project: a.project, proposal: { task: a.task, id: a.id } })
  const pending = pendingProposal(p, proposal, coordinator)
  commit(p, coordinator, { pending, events: [] })
  return pending.task.id
}

function commit(p, coordinator, { pending, mission, tasks, events, settlement }) {
  const at = mission?.at ?? Date.now()
  const closed = mission ? 'Mission launched' : 'Declined proposal'
  if (pending) {
    events.push({
      id: randomUUID(),
      at,
      worker: pending.task.worker,
      kind: 'decision',
      text: mission?.proposalEdited ? 'Launched edited proposal' : mission ? 'Launched proposal' : closed,
      ref: pending.review.id,
      detail: mission?.goal ?? pending.original.goal,
    })
  }

  // save schedules and prepends events before committing its SQLite transaction.
  const before = { ...p }
  const originals = p.tasks.map((t) => ({ ...t }))
  if (mission) {
    p.tasks = [...p.tasks, ...tasks]
    p.missions = [mission, ...(p.missions || [])]
  }
  p.events = [...p.events]
  try {
    // save() prunes the pair histories in place before writing the project.
    if (p.peerGuards) p.peerGuards = structuredClone(p.peerGuards)
    if (pending) {
      const result = mission ? { mission: mission.id } : { declinedAt: at }
      pending.task.proposal = { ...structuredClone(pending.original), ...result }
      pending.task.status = mission ? 'completed' : 'cancelled'
      p.issues = p.issues.map((i) => (i === pending.review ? { ...i, closed } : i))
    }
    if (settlement) Object.assign(p, settlement)
    coordinator.save(p, ...events)
  } catch (error) {
    Object.assign(p, before)
    if (!Object.hasOwn(before, 'missions')) delete p.missions
    p.tasks.forEach((t, i) => Object.assign(t, originals[i]))
    throw error
  }
  coordinator.pump(p)
}
