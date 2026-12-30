import { checkWorkspaceTask } from './conversation-runtime.mjs'
import { noCheckout } from './agent-modules.mjs'
import { requireAssignmentVersion } from './assignment-version.mjs'
import { checkRepairUpdate } from './checks/repair-write.mjs'
import { setCheckRequirement } from './checks/requirements.mjs'
import { decisionRefs } from './decision-gates.mjs'
import { delegationFields } from './delegation-policy.mjs'
import { githubRef } from './github/ref.mjs'
import { githubAssignment } from './github/related.mjs'
import { codeDependencies } from './handoffs.mjs'
import { checkHandoffUpdate, verifyHandoffEvidence } from './handoff-evidence.mjs'
import { verifyFinding } from './finding-evidence.mjs'
import { verifyReply } from './reply-evidence.mjs'
import { revisionContinuation, revisionFeedback } from './revision-input.mjs'
import { owner, revisedDeps, task, validateDeps } from './scheduling.mjs'
import { id } from './store.mjs'
import { check, required } from './validation.mjs'

// Construct a detached assignment. The caller controls queue placement,
// logging and whether to schedule work or stage the task in a mission.
export function newTask(p, w, a, repair) {
  const title = required(a.title, 'Goal')
  const evidence = repair ?? verifyReply(p, a.evidence)
  check(
    repair
      ? repair.source.worker === w.id
      : evidence?.kind !== 'check' && a.expectedCheckRepair === undefined,
    'Review the failed check on the original task before assigning a repair.',
  )
  verifyFinding(p, evidence, w, a.worker)
  verifyHandoffEvidence(p, w, a, evidence)
  check(
    a.handoff === undefined && evidence?.kind !== 'result',
    'Share a result from the completed source task.',
  )
  if (evidence?.kind === 'reply') check(a.worker === w.id, 'Choose an active recipient by ID.')
  const deps = validateDeps(p, a.deps || [], a.key)
  const codeDeps = codeDependencies(p, deps, a.codeDeps)
  check(a.planOnly === undefined || typeof a.planOnly === 'boolean', 'Invalid planning mode')
  if (a.claudeHandoff !== undefined)
    check(
      a.claudeHandoff === true &&
        a.type === 'task' &&
        !p.demo &&
        p.cwd &&
        !w.imported &&
        !w.archived &&
        (w.provider == null || w.provider === 'codex') &&
        w.id === a.worker &&
        !a.parent &&
        !a.planOnly &&
        !repair,
      'Request a Claude Code handoff on a new local Codex assignment.',
    )
  if (a.planOnly) check(!p.demo && w.lead && !a.parent, 'Choose the project lead to draft a mission.')
  if (a.checkAfterDelegation !== undefined)
    check(
      typeof a.checkAfterDelegation === 'boolean' &&
        a.type === 'task' &&
        !p.demo &&
        p.cwd &&
        !repair &&
        !a.parent &&
        !a.planOnly &&
        w.lead &&
        !w.archived &&
        w.id === a.worker &&
        p.workers.filter((x) => x.id === w.id).length === 1,
      'Choose the current lead by ID on a new top-level assignment to check after delegation.',
    )
  if (a.parent) {
    const parent = task(p, a.parent)
    check(
      !parent.planOnly && parent.status === 'working' && owner(p, parent.worker).lead,
      'Choose an active lead assignment',
    )
    check(parent.worker !== w.id, 'Delegate to another worker')
    validateDeps(p, deps, parent.id)
  }
  const t = {
    id: a.key || id(),
    worker: w.id,
    title,
    expected:
      a.expected ||
      (noCheckout(w)
        ? 'Answer the question and distinguish evidence from uncertainty.'
        : 'Complete the goal, verify the result and summarize changes.'),
    context: a.context || '',
    ...(evidence !== undefined && { evidence }),
    files: a.files || '',
    deps,
    codeDeps,
    decisionRefs: decisionRefs(p, a.decisionRefs),
    github: githubAssignment(p, a),
    status: 'queued',
    at: Date.now(),
    parent: a.parent,
    ...(a.parent && { delegatedByLead: false }),
    ...(repair ? { delegation: { mode: 'off' } } : delegationFields(p, w, a)),
    ...(a.planOnly && { planOnly: true }),
    ...(a.claudeHandoff && { claudeHandoff: true }),
    ...(a.checkAfterDelegation && { checkAfterDelegation: true }),
    review: !!(a.planOnly || (a.review ?? p.defaultReview)),
  }
  check(!p.tasks.some((x) => x.id === t.id), 'Task already exists')
  checkWorkspaceTask(w, { ...t, requireCheck: a.requireCheck })
  if (a.requireCheck !== undefined) setCheckRequirement(p, t, a.requireCheck)
  return t
}

// A shared result or incoming handoff names a specific recipient. Protect this before
// initiating an asynchronous stop as well as when editing a queued task.
export function checkResultUpdate(t, next, a) {
  check(
    !(t.ciRepair || t.trackedRepair) || !['reassign', 'editTask'].includes(a.type),
    'This CI repair belongs to the approved agent and check. Cancel it before creating another task.',
  )
  checkRepairUpdate(t, next, a)
  checkHandoffUpdate(t, next, a)
  const message = 'This result is bound to its recipient. Share it again from the source for another agent.'
  check(a.handoff === undefined, message)
  if (!t.handoff && t.evidence?.kind !== 'result') {
    check(a.evidence?.kind !== 'result', message)
    return
  }
  check(a.type !== 'reassign', message)
  if (a.type === 'editTask') {
    check(t.handoff?.to === t.worker && a.worker === t.worker && next?.id === t.worker, message)
    if (a.evidence !== undefined)
      check(
        t.evidence?.kind === 'result' &&
          a.evidence?.kind === 'result' &&
          a.evidence.edited === false &&
          a.evidence.text === t.evidence.text,
        message,
      )
  }
}

// Only change the pending instruction. The closed review keeps its original
// feedback and evidence, even if this edit withdraws the instruction entirely.
function revisionEdit(p, t, a) {
  if (!Object.hasOwn(a, 'revisionFeedback')) return
  requireAssignmentVersion(t, a)
  check(
    !p.demo &&
      !t.planOnly &&
      !t.proposal &&
      revisionFeedback(t) &&
      !p.workers.some((w) => w.run?.task === t.id),
    'Only pending revision feedback can be edited. Review the current assignment.',
  )
  if (a.revisionFeedback === null) return { continuation: undefined }
  const feedback = required(a.revisionFeedback, 'Revision feedback')
  check(feedback.isWellFormed(), 'Revision feedback contains invalid text.')
  return { continuation: revisionContinuation(feedback) }
}

// Validate an edit without changing the current owner, issues or check state.
export function editFields(p, t, next, a) {
  check(
    ['queued', 'waiting', 'interrupted', 'failed'].includes(t.status),
    'Interrupt active work before editing its assignment',
  )
  const title = required(a.title, 'Goal')
  const deps = revisedDeps(p, t, a.deps)
  const prior = (t.codeDeps || []).filter((key) => deps.includes(key))
  const codeDeps = codeDependencies(p, deps, a.codeDeps === undefined ? prior : a.codeDeps, prior)
  // Dropping a locked child from an edit is not consent to waive its code gate.
  for (const key of prior) if (!a.deps?.includes(key) && !codeDeps.includes(key)) codeDeps.push(key)
  if (a.expectedDecisionRefs !== undefined)
    check(
      JSON.stringify(a.expectedDecisionRefs) === JSON.stringify(t.decisionRefs || []),
      'The required decisions changed in another tab. Reopen this assignment.',
    )
  const refs = decisionRefs(p, a.decisionRefs, t.decisionRefs)
  const evidence = verifyReply(p, a.evidence, t.evidence)
  verifyFinding(p, evidence === undefined ? t.evidence : evidence, next, a.worker, t)
  if (evidence?.kind === 'reply') check(a.worker === next?.id, 'Choose an active recipient by ID.')
  if (a.github !== undefined && a.github !== null) {
    const link = githubRef(a.github)
    check(
      link.repo === t.github?.repo && link.kind === t.github.kind && link.number === t.github.number,
      'The GitHub link changed. Reopen the task to review it.',
    )
  }
  check(next, 'Choose a worker')
  if (a.removeMoveCommit !== undefined) {
    requireAssignmentVersion(t, a)
    check(a.removeMoveCommit === true && t.moveCommit, 'Review the current commit requirement.')
  } else if (t.moveCommit) {
    check(next.id === t.worker, 'Review the required commit before changing the receiving agent.')
  }
  if (a.expectedCheckGeneration !== undefined || (t.requireCheck && a.requireCheck === false))
    check(
      a.expectedCheckGeneration === (t.checkGeneration ?? null),
      'Check requirements changed in another tab. Reopen this assignment.',
    )
  return {
    title,
    ...revisionEdit(p, t, a),
    deps,
    codeDeps,
    decisionRefs: refs,
    ...(evidence !== undefined && { evidence }),
    ...(a.github === null ? { github: null } : {}),
    ...(a.removeMoveCommit && { moveCommit: undefined }),
    waitReason: t.moveCommit && !a.removeMoveCommit ? t.waitReason : undefined,
    ...delegationFields(p, next, a, t),
    worker: next.id,
    context: a.context || '',
    expected: a.expected || '',
    files: a.files || '',
    allowOverlap: false,
    review: t.planOnly || (a.review ?? t.review),
  }
}
