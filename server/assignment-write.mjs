import { actionReceipt, requestDigest } from './request-digest.mjs'
import { saveDraft } from './runtime-writes.mjs'
import { setCheckRequirement } from './checks/requirements.mjs'
import { prunePeerGuards } from './peer-guard.mjs'
import { schedule } from './scheduling.mjs'
import { id } from './store.mjs'
import { short } from './turn-context.mjs'
import { stageTaskCeiling } from './usage/ceiling.mjs'

function apply(c, p, a, t, fields) {
  if (!fields) {
    const next = a.next ? p.tasks.findIndex((x) => x.worker === t.worker && x.status === 'queued') : -1
    if (next < 0) p.tasks.push(t)
    else p.tasks.splice(next, 0, t)
    return
  }
  if (t.requireCheck || a.requireCheck !== undefined)
    setCheckRequirement(p, t, a.requireCheck === undefined ? true : a.requireCheck)
  if (t.worker !== fields.worker) c.closeTaskIssues(p, t, 'Reassigned')
  for (const issue of p.issues)
    if (issue.task === t.id && issue.kind === 'dependency' && !issue.closed)
      issue.closed = 'Dependencies changed'
  Object.assign(t, fields)
}

// Coordinator uses this guard for saved assignments and in-flight retries.
// An older writer could hash an unknown ceiling field without applying it.
// Only a committed, bound receipt can attest that the ceiling was installed.
export function checkAssignmentReplay(a, receipt) {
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
