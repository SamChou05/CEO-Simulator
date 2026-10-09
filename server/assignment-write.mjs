import { isDeepStrictEqual } from 'node:util'
import { newTask } from './assignments.mjs'
import { projectDefaults } from './project-defaults.mjs'
import { writeQueue } from './queue-write.mjs'
import { actionDigest, actionReceipt, requestDigest } from './request-digest.mjs'
import { saveDraft } from './runtime-writes.mjs'
import { setCheckRequirement } from './checks/requirements.mjs'
import { prunePeerGuards } from './peer-guard.mjs'
import { revisedDeps, schedule } from './scheduling.mjs'
import { id } from './store.mjs'
import { short } from './turn-context.mjs'
import { stageTaskCeiling } from './usage/ceiling.mjs'
import { check, required } from './validation.mjs'
import { newWorker } from './worker-profiles.mjs'

function apply(c, p, a, t, fields) {
  if (!fields) {
    const next = a.next ? p.tasks.findIndex((x) => x.worker === t.worker && x.status === 'queued') : -1
    if (next < 0) p.tasks.push(t)
    else p.tasks.splice(next, 0, t)
    return
  }
  if (t.requireCheck || a.requireCheck !== undefined)
    setCheckRequirement(p, t, a.requireCheck === undefined ? true : a.requireCheck)
  // An interrupted lead can explicitly link child results before the
  // normal end-of-turn path. The edit above already renews enabled checks.
  if (
    t.checkAfterDelegation &&
    !t.requireCheck &&
    p.tasks.some(
      (child) => child.parent === t.id && !t.deps.includes(child.id) && fields.deps.includes(child.id),
    )
  )
    setCheckRequirement(p, t, true)
  if (t.worker !== fields.worker) {
    delete t.moveNote
    if (t.delegationOrigin) t.delegationOrigin = { ...t.delegationOrigin, reassigned: true }
    const prior = t.deps
    c.closeTaskIssues(p, t, 'Reassigned', 'reassign')
    // Retiring a peer question may have just linked mandatory reports.
    if (t.deps !== prior) fields.deps = revisedDeps(p, t, fields.deps)
  }
  for (const issue of p.issues)
    if (issue.task === t.id && issue.kind === 'dependency' && !issue.closed)
      issue.closed = 'Dependencies changed'
  Object.assign(t, fields)
}

// Coordinator uses this guard for saved assignments and in-flight retries.
// Older writers could hash an unknown field without applying it. Require
// explicit confirmation that the requested guard or limit was enforced.
export function checkAssignmentReplay(a, receipt) {
  if (receipt && a.type === 'startFirstTask' && !receipt.actionRequest)
    throw new Error(
      'This request key cannot confirm the first assignment. Review the project before retrying.',
    )
  if (receipt && (a.expectedTaskOwner !== undefined || receipt.taskOwnerReviewed)) {
    check(
      a.type === 'task' &&
        receipt.actionRequest &&
        receipt.taskOwnerReviewed === true &&
        a.expectedTaskOwner !== undefined &&
        receipt.result === a.key,
      'This request key cannot confirm the reviewed task recipient. Review the assignment.',
    )
    check(
      receipt.actionRequest === actionDigest(a),
      'This request key already created a task. Check Tasks before assigning more work.',
    )
  }
  if (receipt && (a.checkAfterDelegation || receipt.checkAfterDelegation))
    check(
      a.type === 'task' &&
        receipt.actionRequest &&
        receipt.checkAfterDelegation === true &&
        a.checkAfterDelegation === true &&
        receipt.result === a.key,
      'This request key cannot confirm the check after delegation. Review the assignment.',
    )
  if (receipt && (a.turnCeiling !== undefined || receipt.creationCeiling !== undefined)) {
    if (
      a.type !== 'task' ||
      !receipt.actionRequest ||
      receipt.creationCeiling !== a.turnCeiling ||
      receipt.result !== a.key
    )
      throw new Error('This request key cannot confirm the assignment ceiling. Review the task in Usage.')
  }
  if (
    receipt?.shortlistRequest ||
    a.delegation?.mode === 'shortlist' ||
    a.delegation?.recipients !== undefined ||
    a.expectedDelegates !== undefined
  ) {
    if (receipt?.shortlistRequest !== requestDigest(a))
      throw new Error(
        'This request key cannot confirm the delegation shortlist. Review the assignment before trying again.',
      )
  }
}

const firstTaskFields = new Set(['type', 'project', 'key', 'text', 'expectedDefaults', 'expected', 'review'])

// Starting from an empty project must not publish an agent without its
// assignment. There is no asynchronous work between validation and commit.
export function startFirstTask(c, p, a) {
  check(
    Object.keys(a).every((key) => firstTaskFields.has(key)),
    'Only a first message, expected result and review choice are supported here.',
  )
  const title = required(a.text, 'Message')
  const expected = a.expected === undefined ? undefined : required(a.expected, 'Expected result')
  check(a.review === undefined || typeof a.review === 'boolean', 'Review must be a boolean.')
  check(!p.demo && !p.isolated, 'Choose Add agent to start work in this project.')
  check(!p.workers.length, 'An agent already exists. Review the project before sending another message.')
  check(!p.tasks.length, 'This project already has tasks. Review them before starting work.')
  check(!c.preparing.get(p)?.has('codex'), 'A checkout for Codex is already being prepared.')
  check(
    isDeepStrictEqual(projectDefaults(p), a.expectedDefaults),
    'Project defaults changed. Review the current settings before sending.',
  )
  const result = writeQueue(c, p, a, (draft, log, onCommit) => {
    const worker = newWorker(draft, { name: 'Codex', role: 'Developer' }, c.modelCatalog())
    draft.workers = [worker]
    const task = newTask(draft, worker, {
      type: 'task',
      key: a.key,
      worker: worker.id,
      title,
      expected,
      review: a.review,
    })
    draft.tasks.push(task)
    log(worker.id, 'worker', 'Joined the project', worker.id)
    log(worker.id, 'task', 'Assigned “' + short(task.title) + '”', task.id)
    onCommit(() => {
      p.workers.push(worker)
      p.tasks.push(task)
    })
    return { worker: worker.id, task: task.id }
  })
  c.pump(p)
  return result
}

export function writeAssignment(c, p, a, t, fields, request = a) {
  let text = (fields ? 'Updated “' : 'Assigned “') + short((fields || t).title) + '”'
  // Mission staging owns a separate batch transaction.
  if (a.type !== 'task' && a.type !== 'editTask') {
    apply(c, p, a, t, fields)
    c.log(p, t.worker, 'task', text, t.id)
    return
  }

  // A rejected save cannot grant new authority or leave work ready for
  // dispatch on reconnect. Stage only rows changed by insertion or edit.
  const changes = new Map()
  const copy = (row) => {
    const next = { ...row }
    changes.set(row, next)
    return next
  }
  const moving = fields && fields.worker !== t.worker
  const target = fields ? copy(t) : t
  const draft = {
    ...p,
    tasks: p.tasks.map((row) => (row === t ? target : row)),
    issues: fields ? p.issues.map((i) => (i.closed ? i : copy(i))) : p.issues,
    messages: moving
      ? p.messages.map((m) => (m.task === t.id || m.resume === t.id ? copy(m) : m))
      : p.messages,
  }
  const { turnCeiling } = request
  if (turnCeiling !== undefined) {
    stageTaskCeiling(draft, target, request)
    text += ' · Lifetime ceiling of ' + turnCeiling + (turnCeiling === 1 ? ' start' : ' starts')
  }
  apply(c, draft, a, target, fields)
  schedule(draft, [target])
  if (moving && p.peerGuards) {
    draft.peerGuards = p.peerGuards.map((g) => ({ ...g }))
    prunePeerGuards(draft)
  }
  const event = { id: id(), at: Date.now(), kind: 'task', text, worker: target.worker, ref: t.id }
  const op = 'action:' + a.key.trim()
  const receipt = {
    ...actionReceipt(request, t.id),
    ...(a.expectedTaskOwner !== undefined && { taskOwnerReviewed: true }),
    ...(request.checkAfterDelegation && { checkAfterDelegation: true }),
    ...(turnCeiling !== undefined && { creationCeiling: turnCeiling }),
    ...(a.delegation?.mode === 'shortlist' && { shortlistRequest: requestDigest(a) }),
    ...(t.evidence?.kind === 'check' && { repairRequest: requestDigest(a) }),
  }
  draft.calls = { ...p.calls, [op]: receipt }
  draft.events = [event, ...p.events].slice(0, 200)
  saveDraft(c, p, draft, [event])

  // Preserve references held by request, recovery and delivery handlers.
  for (const [row, next] of changes) {
    for (const key of Object.keys(row)) if (!Object.hasOwn(next, key)) delete row[key]
    Object.assign(row, next)
  }
  if (!fields) p.tasks = draft.tasks
  if (turnCeiling !== undefined) p.usage = draft.usage
  if (moving && p.peerGuards) p.peerGuards = draft.peerGuards
  p.events = draft.events
  p.calls[op] = receipt
  c.changed()
}
