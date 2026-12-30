import { noCheckout } from '../../server/agent-modules.mjs'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, Check, ChevronRight, Link2, ListChecks, Plus } from 'lucide-react'
import { codexStatus } from '../codexStatus'
import { LeadModel, SubagentPicker, useSubagents } from './Subagents'
import { Avatar } from '../Avatar'
import { decisionBlocks } from '../../server/decision-gates.mjs'
import { recipientKey } from '../../server/delegation-target.mjs'
import {
  delegationContext,
  LeadPolicy,
  leadPolicy,
  useCopiedDirection,
  useDelegationCheck,
  useManualDelegation,
} from './LeadPolicy'
import { DecisionChooser } from '../decision-gates'
import { TaskTemplates } from '../TaskTemplates'
import { useGitHubAssignment } from '../github/Assignment'
import { useWatchReview } from '../github/WatchReview'
import { linkedOwnerVersion } from '../github/taskLinks'
import { useFileReview } from '../FileReview'
import { useFirstTaskSubmission } from '../useFirstTaskSubmission'
import { useIntentKey } from '../useIntentKey'
import { parseTurnCeiling, TaskCeiling } from '../usage/TaskCeiling'
import type { useTaskDraft } from '../useTaskDraft'
import { by as byId, label as name } from '../model'
import { unique } from '../records'
import type { Worker, Task, DecisionRef } from '../types'
import { OpenWorker, ThreadList, DelegationNotice } from './AgentRows'
import { threadAccount } from './AccountSelect'
import { useMoveBrief } from './MoveBrief'
import { currentDestination, type Destination, moveDestination, MoveReview } from './MoveReview'
import { PendingContinuationNote, useEditContinuation } from './ContinuationNote'
import { CommitFiles } from './MoveCheckout'
import { ReferenceEditor, referenceError } from './Reference'
import { useFindingPicker, useFindingStatus } from './FindingReference'
import { hasDelegatedReview, prerequisiteChoices } from './prerequisites'
import { UnsentTasks } from './UnsentTasks'
import { useIncomingLink } from './IncomingContext'
import { TaskUpdates } from './TaskUpdates'
import { TaskSuggestion } from './TaskSuggestion'
import { useTaskUpdateChoice } from './taskUpdateChoice'
import { usePanel } from './context'
import { currentDraftProject } from '../taskDraftScope'
import { useReplyDismissal } from './ReplyDismissal'
import { submit, value, Head, Footer } from './Panel'
import { active, done, Status } from './TaskRows'

type Form = ReturnType<typeof useTaskDraft>
type Props = {
  task?: Task
  parent?: Task
  people: Worker[]
  checkout?: { owner?: Worker; review: boolean }
  form: Form
}

function DependencyChoice({
  task,
  form,
  assigned,
  omitted,
  textOnly,
}: {
  task: Task
  form: Form
  assigned?: Worker
  omitted?: boolean
  textOnly?: boolean
}) {
  const { p, panel } = usePanel()
  const retained =
    !!task.parent &&
    task.parent === panel.id &&
    p.tasks.find((t) => t.id === panel.id)?.deps.includes(task.id)
  const resultOnly = noCheckout(assigned) || noCheckout(byId(p, task.worker))
  const noCode = resultOnly || task.planOnly || task.status === 'cancelled'
  const chosen = form.deps.includes(task.id)
  if (textOnly && !chosen) return null
  const requireCode = form.codeDeps.includes(task.id)
  const otherCheckout = (byId(p, task.worker)?.cwd || p.cwd) !== (assigned?.cwd || p.cwd)
  return (
    <div>
      <label className="rd-check">
        <input
          type="checkbox"
          name="deps"
          value={task.id}
          checked={chosen}
          disabled={retained}
          onChange={(e) => form.select(task.id, e.target.checked, requireCode)}
        />
        <span className="rd-fill">
          {task.title}
          <span className="rd-muted" style={{ display: 'block' }}>
            {name(p, task.worker)}
            {!textOnly && otherCheckout && ' · Different checkout'}
            {retained && ' · Required for lead review'}
          </span>
        </span>
        <Status task={task} />
      </label>
      {chosen && !textOnly && (
        <div className="rd-dep-options">
          <div className="rd-inline rd-wrap rd-tight">
            <label className="rd-check">
              <input
                type="radio"
                name={'condition-' + task.id}
                checked={!requireCode}
                onChange={() => form.select(task.id, true, false)}
              />
              Result available
            </label>
            <label className="rd-check">
              <input
                type="radio"
                name={'condition-' + task.id}
                checked={requireCode}
                onChange={() => form.select(task.id, true, true)}
                disabled={p.demo || noCode}
              />
              Code present
            </label>
          </div>
          {omitted && <p role="status">Result excerpt omitted on the next attempt.</p>}
          <p className="rd-muted">
            {resultOnly
              ? 'An agent without a checkout can share results only.'
              : noCode
                ? task.planOnly
                  ? 'A read-only plan provides a result only. Choose an implementation task to require code.'
                  : 'The lead will receive the cancellation report. Select Result available to continue without code.'
                : p.demo
                  ? 'Demo tasks share results only.'
                  : requireCode
                    ? 'Requires a new commit in a clean checkout without overlapping work. ' +
                      (assigned?.name || 'The agent') +
                      ' must have that commit with matching files in a clean checkout. Relay won’t merge changes.'
                    : omitted
                      ? 'The prerequisite still applies.'
                      : 'Share the result when complete. Files stay in their checkout.'}
          </p>
        </div>
      )}
    </div>
  )
}

export function TaskForm({ task: t, parent, people, checkout, form }: Props) {
  const scope = usePanel()
  const { p, panel, run, act, open, close, busy, foreground, snapshot } = scope
  const [previewChanged, setPreviewChanged] = useState(false)
  // The worker's recorded branch can lag a manual Git refresh. The path
  // is also what restricts this assignment to agents in the same checkout.
  const reviewCheckout = checkout?.review && !p.demo ? checkout.owner?.cwd || p.cwd : undefined
  const intent = useIntentKey(form.attempts)
  const github = form.github
  const githubAssignment = useGitHubAssignment(p, panel, form.linked)
  const watchReview = useWatchReview(p.id, panel, form.linked || form.evidence?.kind === 'github', open)
  const { worker, setWorker, content, setContent } = form
  const multilineResult = !!form.handoff || /[\r\n]/.test(content.expected)
  const revision = t && !p.demo ? form.revision : undefined
  const revisionHint = useId()
  const missionHint = useId()
  const recipient = useRef<HTMLSelectElement>(null)
  const feedback = revision?.goalOnly ? null : revision?.text.trim()
  const blankFeedback = feedback === ''
  const delegating = !t && !!panel.source
  const canSetCeiling = !p.demo && !t && !parent && !delegating && !form.planOnly
  const turnCeiling = canSetCeiling ? parseTurnCeiling(form.turnCeiling) : undefined
  const manual = useManualDelegation(form, parent, delegating)
  const locked = !!t && (active(t) || done(t) || t.checkRuns?.at(-1)?.status === 'running')
  const stale = !!t && !locked && form.stale
  // Only an explicit change in this editor can authorize a new owner.
  // A later reconnect must not silently restore an invalidated selection.
  const [destination, setDestination] = useState<Destination>(null)
  const selected = unique(people, worker)
  // A remote reassignment conflicts with the draft. Preserve its original owner until reload.
  const moving = !!t && !stale && !locked && worker !== t.worker
  const draftOmissions =
    t && !p.demo && !stale && !locked && !moving && t.moveNote?.worker === t.worker
      ? t.moveNote.omitResults
      : undefined
  if (destination && !currentDestination(destination, selected)) setDestination(null)
  const changedDestination = moving && !destination
  const assigned = changedDestination ? undefined : selected
  // Removing the gate may immediately start work, even on the original owner.
  // Forget consent on any change so returning to an earlier target cannot revive it.
  const [waiver, setWaiver] = useState<string>()
  const waiverScope =
    t?.moveCommit &&
    t.assignmentVersion &&
    assigned?.missionVersion &&
    !stale &&
    !locked &&
    !p.activityStale &&
    !p.storageHold
      ? JSON.stringify([p.id, t.id, t.assignmentVersion, assigned.id, assigned.missionVersion])
      : undefined
  if (waiver && waiver !== waiverScope) setWaiver(undefined)
  const removeCommit = !!waiver && waiver === waiverScope
  const owner = moving && byId(p, t.worker)
  const moveBrief = useMoveBrief(t, moving ? worker : undefined, form.decisionRefs)
  const dismissal = useReplyDismissal(t, moving ? destination : undefined)
  const continuation = useEditContinuation(t, moving ? assigned : undefined)
  // Switching agents must never discard a file scope, check or other requirement.
  // Let the author remove incompatible inputs or return to the previous agent.
  const draftOwner = !t && !p.demo ? (assigned ?? unique(p.workers, worker)) : undefined
  const detached = noCheckout(assigned)
  const needsCheckout =
    detached &&
    !!(content.files.trim() || form.requireCheck || form.codeDeps.length || form.claudeHandoff || checkout)
  const textOnly = draftOwner?.provider === 'claude' ? threadAccount(scope, draftOwner) : undefined
  const unsupported =
    textOnly &&
    [
      content.files.trim() && 'file scope',
      form.requireCheck && 'required check',
      (form.deps.length || form.codeDeps.length) && 'prerequisites',
      (form.evidence || form.fileEvidence) && 'reference',
      github && form.linked && 'GitHub link',
    ]
      .filter(Boolean)
      .join(', ')
  const textHold =
    textOnly &&
    (textOnly.problem
      ? draftOwner?.textAssignmentHold === 'new-worker'
        ? 'This session cannot accept new tasks. Choose another agent.'
        : textOnly.problem + '. Verify this session or choose another agent.'
      : delegating || parent || checkout
        ? 'Choose another agent for this assignment.'
        : unsupported
          ? 'Choose another agent or remove the following (' + unsupported + ').'
          : undefined)
  const queueNotice =
    !t &&
    !textOnly &&
    !p.demo &&
    snapshot &&
    codexStatus(snapshot, assigned ?? (snapshot.accounts?.length ? {} : undefined)).banner
  const [expectedRecipient, setExpectedRecipient] = useState(() =>
    delegating ? recipientKey(p, assigned) : undefined,
  )
  const linkedDraft = !t && !!github && form.linked
  const [githubOwner, setGitHubOwner] = useState(() => linkedOwnerVersion(assigned))
  const changedRecipient =
    assigned &&
    (form.ownerChanged ||
      (delegating && expectedRecipient !== recipientKey(p, assigned)) ||
      (linkedDraft && githubOwner !== linkedOwnerVersion(assigned)))
  const incoming = useIncomingLink(
    changedRecipient || textOnly ? undefined : assigned,
    form.planOnly ? 'plan' : 'task',
  )
  const repair = t?.evidence?.kind === 'check'
  const updates = useTaskUpdateChoice(
    p,
    snapshot,
    assigned,
    t,
    !form.planOnly &&
      !repair &&
      !parent &&
      !delegating &&
      !textOnly &&
      form.evidence?.kind !== 'result' &&
      form.evidence?.kind !== 'check',
    form.completionUpdate,
  )
  const fixedReview = form.planOnly || repair
  const policy = leadPolicy(p, assigned, form, t, delegating || !!t?.parent || repair)
  const delegatedReview = hasDelegatedReview(p.tasks, t)
  const check = useDelegationCheck(form, policy, !t && !parent && !detached)
  const canHandoff =
    canSetCeiling && !detached && p.cwd && assigned && !assigned.imported && !textOnly && !repair
  const helpers = useSubagents(
    !t && !parent && policy.editable && form.policy.mode === 'project' && !assigned?.imported
      ? assigned?.id
      : undefined,
    !!check?.checked,
    policy.slots,
    !!form.claudeHandoff,
  )
  const team = !!helpers.modelLeadKey
  const teamConflict =
    team &&
    [
      checkout && 'checkout',
      turnCeiling != null && turnCeiling < 3 && 'a turn ceiling below three',
      content.files.trim() && 'file scope',
      (form.requireCheck || check?.checked) && 'required checks',
      form.claudeHandoff && 'Claude Code handoff',
      (form.deps.length || form.codeDeps.length) && 'prerequisites',
      (form.evidence || form.fileEvidence) && 'references',
      linkedDraft && 'GitHub link',
      form.decisionRefs.length && 'required decisions',
      form.completionUpdate?.mode === 'once' && 'one-time update',
    ]
      .filter(Boolean)
      .join(', ')
  const copied = useCopiedDirection(form, !p.demo && !t && !delegating && !!panel.task, assigned)
  const needsLead = form.planOnly && !assigned?.lead
  const blankGoal = !!content.title && !content.title.trim()
  // File names originate in the checkout. Only a reviewed scope belongs
  // alongside the user's instructions and in the public ownership list.
  const confirmScope = (panel.evidenceKind === 'files' || !!checkout?.review) && !!content.files.trim()
  const scopePending = confirmScope && form.confirmedScope !== content.files
  const referenceBlocked = !!referenceError(form.evidence)
  const picker = useFindingPicker(!t && !textOnly && !form.evidence, (evidence) => form.update({ evidence }))
  const finding = useFindingStatus(p, referenceBlocked ? undefined : form.evidence)
  const staleFinding = finding !== undefined && finding !== 'current' && (!t || worker !== t.worker)
  const invalidCodeGate = form.codeDeps.some((id) => {
    if (t?.codeDeps?.includes(id)) return false
    const producer = p.tasks.find((v) => v.id === id)
    return producer?.planOnly || producer?.status === 'cancelled'
  })
  const { dependencies, unavailable } = prerequisiteChoices(p.tasks, form.deps, t?.id, parent?.id)
  const standalone = form.reviewedOwner !== undefined
  const changedSettings =
    form.reviewedOwner &&
    assigned &&
    !form.ownerChanged &&
    form.reviewedOwner.version !== assigned.missionVersion
  const uncertainProject = standalone && !currentDraftProject(p, panel, snapshot)
  // A shortcut must not reset an explicit delegation policy, displace a
  // one-time sender or confirm a changed owner on the developer's behalf.
  const suggestAgent =
    !t &&
    !delegating &&
    !parent &&
    !form.planOnly &&
    !form.delegate &&
    !form.claudeHandoff &&
    !team &&
    !helpers.keys.length &&
    !('delegation' in policy.fields) &&
    form.completionUpdate?.mode !== 'once' &&
    !changedRecipient &&
    !changedSettings &&
    !uncertainProject &&
    !textHold &&
    people.length > 1 &&
    !!content.title.trim()
  const mission =
    !form.claudeHandoff &&
    !team &&
    !helpers.keys.length &&
    standalone &&
    !uncertainProject &&
    !panel.decisionPin &&
    !form.planOnly &&
    !form.delegate
      ? scope.activeMission
      : undefined
  // An edit can retain a previously accepted pin while the task waits.
  // Only a newly selected requirement must still be current to save.
  const staleDecision =
    !delegating &&
    decisionBlocks(p, form).some(
      (block: DecisionRef) =>
        !form.acceptedRefs.some((ref) => ref.id === block.id && ref.revision === block.revision),
    )
  const holdPlan = form.handoff?.source.mode === 'lead'
  const baseBlocked =
    busy ||
    (!!holdPlan && !form.planOnly) ||
    uncertainProject ||
    updates.blocked ||
    needsCheckout ||
    !!textHold ||
    changedSettings ||
    staleDecision ||
    turnCeiling === null ||
    !assigned ||
    (moving && !!t.moveCommit && !removeCommit) ||
    (repair && (assigned.id !== t.worker || !content.expected.trim())) ||
    needsLead ||
    helpers.blocked ||
    !!teamConflict ||
    policy.blocked ||
    copied.blocked ||
    scopePending ||
    referenceBlocked ||
    picker.pending ||
    staleFinding ||
    invalidCodeGate ||
    unavailable.length > 0 ||
    blankGoal ||
    blankFeedback ||
    moveBrief.blocked ||
    dismissal.blocked ||
    continuation.blocked ||
    stale ||
    manual.blocked ||
    changedRecipient ||
    locked ||
    watchReview.blocked ||
    githubAssignment.blocked
  const handoff = useFirstTaskSubmission(scope, form.draft, assigned, !!baseBlocked)
  const lockedFields = busy || handoff.working
  const blocked = baseBlocked || handoff.blocked
  // A live update can invalidate the assignment without a local edit.
  // Revoke both an outstanding file read and a previously offered override.
  const fileReview = useFileReview(p, form, act, foreground !== false && !blocked)
  const settingsNotice = useRef<HTMLDivElement>(null)
  const beforeLeaving = useRef<{ version?: string } | null>(null)
  // Reveal changes made during team setup without scrolling on a live update
  // while typing or on return from an unrelated overlay.
  useLayoutEffect(() => {
    if (foreground === false) {
      beforeLeaving.current ??= { version: assigned?.missionVersion }
      return
    }
    if (beforeLeaving.current && beforeLeaving.current.version !== assigned?.missionVersion)
      settingsNotice.current?.scrollIntoView({ block: 'nearest' })
    beforeLeaving.current = null
  }, [foreground, assigned?.missionVersion])
  const submittedFrom = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (busy) return
    const target = submittedFrom.current
    submittedFrom.current = null
    // Re-enable keyboard retry after a failed save, without taking focus
    // back from someone who has navigated elsewhere.
    if (foreground !== false && target?.isConnected && document.activeElement === document.body)
      target.focus({ preventScroll: true })
  }, [busy, foreground])
  function chooseWorker(id: string) {
    const next = unique(people, id)
    if (t) setDestination(id !== t.worker ? moveDestination(next) : null)
    if (delegating) setExpectedRecipient(recipientKey(p, next))
    if (!t && github) setGitHubOwner(linkedOwnerVersion(next))
    setWorker(id)
  }
  function save(fields: FormData) {
    if (blocked || fileReview.blocked || !value(fields, 'title')) return
    if (form.evidence?.kind === 'preview' && panel.previewCheck && !panel.previewCheck.current()) {
      setPreviewChanged(true)
      return
    }
    const writtenContext = value(fields, 'context')
    const context = delegationContext(writtenContext, !team && policy.canAsk && fields.has('delegate'))
    const data = {
      worker,
      title: value(fields, 'title'),
      context,
      ...(form.evidence !== undefined && { evidence: form.evidence }),
      expected: value(fields, 'expected'),
      files: value(fields, 'files'),
      // A live snapshot can remove inputs between selection and submit.
      deps: form.deps,
      codeDeps: form.codeDeps,
      decisionRefs: form.decisionRefs,
      expectedDecisionRefs: t && form.acceptedRefs,
      expectedAssignmentVersion: t && form.assignmentVersion,
      ...(removeCommit && { removeMoveCommit: true }),
      ...((moving || removeCommit) && assigned?.missionVersion && { expectedOwner: assigned.missionVersion }),
      ...moveBrief.fields,
      ...dismissal.fields,
      ...continuation.fields,
      ...(revision && feedback !== revision.original.trim() && { revisionFeedback: feedback }),
      ...(!p.demo && { requireCheck: form.requireCheck, expectedCheckGeneration: t && form.checkGeneration }),
      ...(github ? { github: form.linked ? github : null } : {}),
      ...githubAssignment.fields,
      ...(linkedDraft && githubOwner !== undefined && { expectedGitHubOwner: githubOwner }),
      ...policy.fields,
      ...(canHandoff && form.claudeHandoff && { claudeHandoff: true }),
      ...(helpers.modelLeadKey && { modelLeadKey: helpers.modelLeadKey }),
      ...(helpers.keys.length && { subagentKeys: helpers.keys }),
      ...(check?.checked && { checkAfterDelegation: true }),
      review: fixedReview || fields.has('review'),
      ...updates.fields,
      ...(turnCeiling != null && { turnCeiling }),
      ...(!t && form.planOnly && { planOnly: true }),
    }
    fileReview.verify(() => {
      if (!watchReview.current()) return
      const payload = {
        ...data,
        id: t?.id,
        parent: parent?.id,
        ...(delegating && { expectedParentAttempt: panel.expectedParentAttempt, expectedRecipient }),
      }
      // Losing a lead can reset delegation, the extra check and the generated
      // instruction. A new owner for the same work must not mint a second task
      // after a lost response. The server compares the complete request.
      const identity = standalone
        ? {
            ...payload,
            context: writtenContext,
            worker: undefined,
            delegation: undefined,
            expectedDelegates: undefined,
            checkAfterDelegation: undefined,
          }
        : payload
      const request = t
        ? payload
        : {
            ...payload,
            key: intent.keyFor(identity),
            ...(standalone && assigned?.missionVersion && { expectedTaskOwner: assigned.missionVersion }),
          }
      submittedFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const done = () => {
        intent.clear()
        if (parent) open({ kind: 'task', id: parent.id })
        else close()
      }
      if (handoff.first) void handoff.send(request, done)
      else void run(t ? 'editTask' : 'task', request, done)
    })
  }
  return (
    <>
      <Head
        icon={<ListChecks size={19} />}
        title={t ? 'Edit task' : delegating ? 'Delegate task' : 'New task'}
        detail={(p.demo ? 'Demo · ' : '') + (parent ? name(p, parent.worker) + ' · ' + parent.title : p.name)}
      />
      {!people.length && checkout?.owner?.cwd ? (
        <div className="rd-body">
          <p>Restore the agent for this worktree to assign the task.</p>
          <OpenWorker id={checkout.owner.id} />
        </div>
      ) : !people.length ? (
        <div className="rd-body">
          <UnsentTasks recovery={form.recovery} />
          <p>
            {checkout
              ? 'Add an agent in the shared checkout to work on this file.'
              : 'Add an agent to own this task.'}
          </p>
          <button
            className="rd-primary"
            onClick={() =>
              open({
                kind: 'worker',
                file: panel.file,
                evidenceKind: panel.evidenceKind,
                onWorkerCreated: setWorker,
              })
            }
          >
            <Plus size={16} />
            Add agent
          </button>
        </div>
      ) : (
        <form
          className="rd-form"
          onSubmit={submit(save)}
          aria-busy={busy || handoff.working}
          data-workspace-draft={form.changedSource ? 'task' : undefined}
        >
          <div className="rd-body">
            {handoff.hold && (
              <div role="alert" className="rd-box rd-callout">
                {handoff.hold}
                {handoff.first?.failed && (
                  <button className="rd-btn rd-mini" type="button" onClick={handoff.retrySave}>
                    Retry save
                  </button>
                )}
              </div>
            )}
            {handoff.receipt && !handoff.working && !handoff.hold && (
              <p className="rd-box rd-callout" role="alert">
                Delivery unconfirmed. Check Tasks before retrying. Retry uses the same request.
              </p>
            )}
            {handoff.error && (
              <p className="rd-warn" role="alert">
                {handoff.error}
              </p>
            )}
            {handoff.missingReference && (
              <div className="rd-box rd-callout" role="alert">
                References stay in the original window. Add the reference again or review this task without
                it.
                <button
                  type="button"
                  className="rd-btn rd-mini"
                  onClick={() => handoff.reviewReference(true)}
                >
                  Continue without reference
                </button>
              </div>
            )}
            <fieldset inert={!!handoff.receipt} disabled={lockedFields} style={{ display: 'contents' }}>
              {previewChanged && form.evidence?.kind === 'preview' && (
                <p className="rd-box rd-callout" role="alert">
                  This preview check changed. Go back and review it before assigning, or remove the reference
                  to create an unlinked task.
                </p>
              )}
              {manual.staleParent && !busy && (
                <p role="alert" className="rd-box rd-callout">
                  The lead’s turn is ending or the assignment changed. Copy any text you want to keep, then
                  reopen Delegate task on the active assignment.
                </p>
              )}
              {stale && !busy && (
                <div role="alert" className="rd-box rd-callout">
                  This assignment changed in another tab. Your draft is still here. Reloading replaces it with
                  the latest assignment.
                  <button type="button" className="rd-btn rd-mini" onClick={form.reload}>
                    Reload assignment
                  </button>
                </div>
              )}
              {locked && !busy && (
                <p className="rd-muted" role="status">
                  This assignment is no longer available to edit. Your draft is still here.
                </p>
              )}
              <UnsentTasks recovery={form.recovery} />
              <TaskTemplates
                key={'templates:' + form.assignmentVersion}
                initial={panel.taskTemplate}
                project={p.id}
                content={content}
                scopePending={scopePending}
                apply={(next) => {
                  if (check?.checked) check.change(false)
                  setContent(next)
                }}
              />
              <label className="rd-field">
                Goal
                <textarea
                  autoFocus
                  required
                  name="title"
                  rows={2}
                  placeholder="What should the agent accomplish?"
                  value={content.title}
                  onChange={(e) => setContent({ ...content, title: e.target.value })}
                  aria-invalid={blankGoal}
                />
                {blankGoal && (
                  <span className="rd-muted" role="alert">
                    Enter a goal before assigning this task.
                  </span>
                )}
              </label>
              {revision && (
                <div className="rd-stack rd-tight">
                  <label className="rd-field">
                    Revision feedback
                    <textarea
                      name="revisionFeedback"
                      rows={3}
                      required={!revision.goalOnly}
                      disabled={revision.goalOnly}
                      aria-invalid={blankFeedback}
                      aria-describedby={revisionHint}
                      aria-errormessage={blankFeedback ? revisionHint + '-error' : undefined}
                      value={revision.text}
                      onChange={(e) => form.update({ revision: { ...revision, text: e.target.value } })}
                    />
                  </label>
                  <label className="rd-check">
                    <input
                      type="checkbox"
                      checked={revision.goalOnly}
                      onChange={(e) => form.update({ revision: { ...revision, goalOnly: e.target.checked } })}
                    />
                    Use goal only
                  </label>
                  <span id={revisionHint} className="rd-muted">
                    {revision.goalOnly
                      ? 'The agent will receive the goal without this feedback.'
                      : 'The agent will receive this feedback after the goal.'}{' '}
                    The original review stays unchanged.
                  </span>
                  {blankFeedback && (
                    <span id={revisionHint + '-error'} className="rd-warn" role="alert">
                      Enter feedback or select Use goal only.
                    </span>
                  )}
                </div>
              )}
              <label className="rd-field">
                Assign to
                <span className="rd-inline">
                  <Avatar agent={assigned} size={30} />
                  <select
                    ref={recipient}
                    disabled={!!t?.handoff || t?.evidence?.kind === 'handoff' || repair}
                    aria-describedby={mission ? missionHint : undefined}
                    value={changedRecipient ? '' : assigned?.id || ''}
                    required
                    onChange={(e) => chooseWorker(e.target.value)}
                  >
                    {(!assigned || changedRecipient) && (
                      <option value="" disabled>
                        {changedRecipient || changedDestination
                          ? 'Agent changed · Choose again'
                          : repair
                            ? 'Repair agent unavailable'
                            : 'Agent unavailable · Choose another'}
                      </option>
                    )}
                    <ThreadList workers={people} showBranch={!reviewCheckout} />
                  </select>
                </span>
                {changedRecipient && (
                  <span className="rd-muted" role="alert">
                    {form.ownerChanged
                      ? 'Agent settings, team or checkout changed. Review the agent and choose again to confirm.'
                      : linkedDraft
                        ? 'Agent settings or checkout changed. Review the agent and choose again to confirm.'
                        : 'The agent’s name, role or checkout changed. Choose an agent again to confirm.'}
                  </span>
                )}
                {checkout && !textOnly && (
                  <span className="rd-muted">
                    Showing agents in{' '}
                    {reviewCheckout ? (
                      <code className="rd-copy" dir="ltr">
                        {reviewCheckout}
                      </code>
                    ) : (
                      assigned?.branch || p.branch || 'this checkout'
                    )}
                    .
                  </span>
                )}
              </label>
              <LeadModel picker={helpers} />
              {teamConflict && (
                <span role="alert" className="rd-warn">
                  Remove incompatible options ({teamConflict}) or switch back to the current agent settings.
                </span>
              )}
              {suggestAgent && assigned && (
                <TaskSuggestion
                  people={people}
                  assigned={assigned}
                  content={content}
                  choose={(id) => {
                    chooseWorker(id)
                    recipient.current?.focus()
                  }}
                />
              )}
              {mission && (
                <p className="rd-muted" id={missionHint} role="status">
                  This task is separate from the filtered mission “<bdi>{mission.name}</bdi>”.
                  {assigned && !changedRecipient && !mission.participants.has(assigned.id) && (
                    <strong> The selected agent is outside this filter.</strong>
                  )}
                </p>
              )}
              {detached &&
                (needsCheckout ? (
                  <p role="alert" className="rd-warn">
                    Remove file scope, code requirements or handoff options, or choose an agent with a
                    checkout.
                  </p>
                ) : (
                  <p className="rd-muted">No checkout. Share source material in the task context.</p>
                ))}
              {textOnly && (
                <div className="rd-stack rd-tight rd-muted" role={textHold ? 'alert' : 'status'}>
                  <span>
                    This form sends an independent text task. No checkout or tools. For reviewed file edits,
                    open Propose code changes in a fresh Claude thread.
                  </span>
                  {textHold && <span className="rd-warn">{textHold}</span>}
                </div>
              )}
              {changedSettings && assigned && (
                <div ref={settingsNotice} className="rd-stack rd-tight rd-box rd-callout">
                  <span role="alert">
                    Agent settings or delegation options changed. Review before assigning.
                  </span>
                  <div className="rd-inline rd-wrap rd-space">
                    <OpenWorker id={assigned.id} />
                    <button
                      key={assigned.missionVersion}
                      type="button"
                      className="rd-btn rd-mini"
                      disabled={busy || uncertainProject || !assigned.missionVersion}
                      onClick={form.confirmSettings}
                    >
                      Use current settings
                    </button>
                  </div>
                </div>
              )}
              {changedDestination && (
                <p className="rd-warn" role="status">
                  The destination changed. Choose an agent again.
                </p>
              )}
              {t?.moveCommit && (
                <div className="rd-box rd-stack rd-tight">
                  <strong>
                    Required commit · <bdi>{t.moveCommit.branch}</bdi>
                  </strong>
                  <code className="rd-copy">{t.moveCommit.revision}</code>
                  <CommitFiles changes={t.moveCommit} />
                  <label className="rd-check">
                    <input
                      type="checkbox"
                      checked={removeCommit}
                      disabled={!waiverScope || fileReview.blocked}
                      onChange={(e) => setWaiver(e.target.checked ? waiverScope : undefined)}
                    />
                    Remove commit requirement
                  </label>
                  <span className="rd-muted">
                    {!waiverScope
                      ? 'Review the current assignment and agent before removing this requirement.'
                      : removeCommit
                        ? 'Saving may start the assignment without this commit.'
                        : 'This requirement is tied to the receiving checkout. Remove it to change agents.'}
                  </span>
                </div>
              )}
              {t && (
                <PendingContinuationNote
                  task={t}
                  deps={draftOmissions ? form.deps : undefined}
                  moving={moving && !!assigned}
                />
              )}
              {owner && assigned && (
                <MoveReview
                  task={t}
                  from={owner}
                  to={assigned}
                  pendingReplies={dismissal.panel}
                  sharedBrief={moveBrief.panel}
                  draft={form.draft}
                />
              )}
              {continuation.panel}
              {!team && queueNotice && (
                <div className="rd-inline rd-wrap rd-muted" role="status">
                  {queueNotice}
                  <button
                    type="button"
                    className="rd-link"
                    onClick={() => open({ kind: 'settings', tab: 'account' })}
                  >
                    Connection settings
                  </button>
                </div>
              )}
              {assigned?.queuePaused && (
                <span className="rd-muted" role="status">
                  This assignment will wait until {assigned.name}’s queue resumes.
                </span>
              )}
              {!team && !p.demo && !parent && (form.planOnly || (!t && assigned?.lead)) && (
                <div className="rd-stack rd-tight">
                  <label className="rd-check">
                    <input
                      type="checkbox"
                      checked={form.planOnly}
                      disabled={!!t || holdPlan}
                      onChange={(e) => form.update({ planOnly: e.target.checked, delegate: false })}
                    />
                    <span>Draft a mission for my review</span>
                  </label>
                  {form.planOnly && (
                    <span className="rd-muted">
                      The lead gets one read-only planning turn. You can edit the proposed stages and choose
                      when to launch.
                    </span>
                  )}
                  {form.planOnly && assigned?.codex && !assigned.managedDelegation && <DelegationNotice />}
                  {needsLead && (
                    <span role="alert" className="rd-muted">
                      Choose the project lead to draft this mission.
                    </span>
                  )}
                </div>
              )}
              {!team && incoming}
              {assigned && !changedRecipient && !textOnly && !form.planOnly && !t?.proposal && !locked && (
                <TaskUpdates
                  key={assigned.id}
                  settings={updates}
                  change={(completionUpdate) => form.update({ completionUpdate })}
                  sender={assigned}
                  title={content.title}
                  review={fixedReview || content.review}
                />
              )}
              {(!team || check?.checked || form.policy.limit) && (
                <LeadPolicy form={form} task={t} assigned={assigned} policy={policy} check={check} />
              )}
              {!t &&
                !p.demo &&
                !parent &&
                !delegating &&
                !form.planOnly &&
                assigned &&
                !assigned.lead &&
                !assigned.imported &&
                !textOnly &&
                !people.some((person) => person.lead) &&
                helpers.accounts.some((a) => a.provider !== 'codex') && (
                  <div className="rd-box rd-stack rd-tight">
                    <strong>Use subagent models</strong>
                    <span className="rd-muted">
                      Enable Team lead for this agent to let it choose helpers across providers. Set the team
                      size limit above your current agent count.
                    </span>
                    <div className="rd-inline rd-wrap">
                      <button
                        type="button"
                        className="rd-link"
                        onClick={() => open({ kind: 'worker', id: assigned.id })}
                      >
                        Edit agent
                      </button>
                      <button
                        type="button"
                        className="rd-link"
                        onClick={() => open({ kind: 'settings', tab: 'project' })}
                      >
                        Agent limits
                      </button>
                    </div>
                  </div>
                )}
              {canHandoff && (!team || form.claudeHandoff) && (
                <label className="rd-check">
                  <input
                    type="checkbox"
                    checked={!!form.claudeHandoff}
                    onChange={(event) => form.update({ claudeHandoff: event.target.checked })}
                  />
                  <span>
                    Prepare a Claude Code handoff
                    {form.claudeHandoff && (
                      <span className="rd-muted" style={{ display: 'block' }}>
                        {assigned.name} will be asked to draft a brief and wait in Inbox. You choose a
                        subscription, submit in Claude Code and review the answer before returning it.
                      </span>
                    )}
                  </span>
                </label>
              )}
              <SubagentPicker picker={helpers} />
              {canSetCeiling && (
                <TaskCeiling text={form.turnCeiling} change={(turnCeiling) => form.update({ turnCeiling })} />
              )}
              {github && (!team || form.linked) && (
                <label className="rd-check">
                  <input
                    type="checkbox"
                    checked={form.linked}
                    onChange={(e) => form.update({ linked: e.target.checked })}
                  />
                  <span className="rd-fill rd-stack rd-tight">
                    <span>
                      Link to {github.repo} · {github.kind === 'pr' ? 'PR' : 'Issue'} #{github.number}
                    </span>
                    <span className="rd-muted">Changing the link leaves your context text intact.</span>
                  </span>
                </label>
              )}
              {githubAssignment.notice}
              {watchReview.notice}
              {(!team || picker.pending) && picker.control}
            </fieldset>
            <ReferenceEditor
              findingStatus={finding}
              disabled={lockedFields || !!handoff.receipt}
              evidence={form.evidence}
              onChange={(evidence) =>
                form.update({ evidence, ...(!evidence && { fileEvidence: undefined }) })
              }
            />
            {staleFinding && finding !== 'checking' && (
              <span role="alert" className="rd-warn">
                Remove this outdated reference before assigning it to an agent.
              </span>
            )}
            <fieldset inert={!!handoff.receipt} disabled={lockedFields} style={{ display: 'contents' }}>
              {copied.notice}
              <label className="rd-field">
                Context
                <textarea
                  ref={copied.contextRef}
                  name="context"
                  rows={2}
                  placeholder="Constraints, links, or details for this task"
                  value={content.context}
                  onChange={(e) => setContent({ ...content, context: e.target.value })}
                />
              </label>
              <label className="rd-field">
                Expected result
                <textarea
                  rows={multilineResult ? 2 : 1}
                  name="expected"
                  aria-description={
                    multilineResult ? undefined : 'Enter to submit. Shift+Enter for a new line.'
                  }
                  onKeyDown={(event) => {
                    // Keep the original single-line shortcut. Once a result spans
                    // lines or comes from a first assignment, Enter edits the text.
                    if (
                      multilineResult ||
                      event.key !== 'Enter' ||
                      event.nativeEvent.isComposing ||
                      event.shiftKey ||
                      event.altKey ||
                      event.metaKey ||
                      event.ctrlKey
                    )
                      return
                    event.preventDefault()
                    if (!event.repeat) event.currentTarget.form?.requestSubmit()
                  }}
                  required={repair}
                  placeholder={
                    team || textOnly || detached
                      ? 'What should the answer include?'
                      : 'Verified changes and a summary'
                  }
                  value={content.expected}
                  onChange={(e) => setContent({ ...content, expected: e.target.value })}
                />
              </label>
              {((!team && !textOnly && !detached) || content.files) && (
                <label className="rd-field">
                  File scope
                  <input
                    name="files"
                    placeholder="src/auth, tests/session.test.ts"
                    value={content.files}
                    onChange={(e) => setContent({ ...content, files: e.target.value })}
                  />
                  <span className="rd-muted">
                    Separate files or folders with commas to flag overlapping work.
                  </span>
                </label>
              )}
              {confirmScope && !textOnly && (
                <label className="rd-check">
                  <input
                    type="checkbox"
                    name="confirmScope"
                    checked={!scopePending}
                    onChange={(e) =>
                      form.update({ confirmedScope: e.target.checked ? content.files : undefined })
                    }
                  />
                  Use these paths as the assignment’s file scope and share them with the team
                </label>
              )}
              <label className="rd-check">
                <input
                  type="checkbox"
                  name="review"
                  disabled={fixedReview}
                  checked={fixedReview || content.review}
                  onChange={(e) => setContent({ ...content, review: e.target.checked })}
                />
                <span>
                  {form.planOnly
                    ? 'Mission proposals always require your review'
                    : repair
                      ? 'Check repairs require your review'
                      : 'Ask me to review the result before marking this task complete'}
                </span>
              </label>
              {!p.demo && ((!team && !textOnly && !detached) || form.requireCheck) && (
                <>
                  <label className="rd-check">
                    <input
                      type="checkbox"
                      name="requireCheck"
                      checked={form.requireCheck}
                      onChange={(e) => form.update({ requireCheck: e.target.checked })}
                    />
                    <span>
                      {delegatedReview
                        ? 'Require a passing check for this delegated review'
                        : 'Require a passing check before starting'}
                    </span>
                  </label>
                  {form.requireCheck && !textOnly ? (
                    <span className="rd-muted">
                      {t?.checkWaitingForReports
                        ? 'Once delegated work finishes, open the task or Inbox to review and run a fresh check.'
                        : 'After saving, open the task or Inbox to review and run a command in the assigned agent’s clean Git checkout. Editing this task requires a fresh check.'}
                    </span>
                  ) : delegatedReview && t?.requireCheck ? (
                    <span className="rd-warn">
                      Saving removes the check for this review. New delegated work will still require a check.
                    </span>
                  ) : null}
                </>
              )}
              {manual.preview}
              {staleDecision && (
                <span className="rd-warn" role="alert">
                  A required decision changed. Uncheck the outdated version, then select the current decision
                  if it still applies.
                </span>
              )}
              {(!team || form.decisionRefs.length > 0) && (
                <DecisionChooser
                  key={'decisions:' + form.assignmentVersion}
                  p={p}
                  selected={form.decisionRefs}
                  reselectCurrent={!t && !delegating}
                  onChange={(decisionRefs) => form.update({ decisionRefs })}
                />
              )}
              {unavailable.map(({ id, title, reason }) => (
                <div className="rd-box rd-stack rd-tight" key={id} role="alert">
                  <strong>Prerequisite unavailable</strong>
                  <span>
                    {title} · {form.codeDeps.includes(id) ? 'Code present' : 'Result available'}
                  </span>
                  <span className="rd-muted">
                    {reason} Remove this prerequisite or wait for the dependency to change.
                  </span>
                  <button
                    type="button"
                    className="rd-btn rd-mini"
                    onClick={() => form.select(id, false, false)}
                  >
                    Remove prerequisite
                  </button>
                </div>
              ))}
              {invalidCodeGate && !unavailable.length && (
                <span role="alert" className="rd-muted">
                  A selected prerequisite cannot provide code. Choose Result available to continue.
                </span>
              )}
              {dependencies.length > 0 && ((!team && !textOnly) || form.deps.length > 0) && (
                <details className="rd-deps" open={!!form.deps.length}>
                  <summary>
                    <Link2 size={15} />
                    Start after…
                    <ChevronRight size={14} />
                  </summary>
                  <div className="rd-choices">
                    {dependencies.map((v) => (
                      <DependencyChoice
                        key={v.id}
                        task={v}
                        form={form}
                        assigned={assigned}
                        omitted={draftOmissions?.includes(v.id)}
                        textOnly={!!textOnly}
                      />
                    ))}
                  </div>
                </details>
              )}
              {fileReview.notice}
            </fieldset>
          </div>
          <Footer
            disabled={blocked || fileReview.blocked || handoff.working}
            label={
              handoff.receipt && handoff.first?.restored
                ? 'Retry assignment'
                : t
                  ? 'Save changes'
                  : form.planOnly
                    ? 'Request plan'
                    : delegating
                      ? 'Delegate task'
                      : 'Assign task'
            }
            icon={t ? <Check size={15} /> : <ArrowRight size={15} />}
          >
            {uncertainProject && (
              <span className="rd-warn" role="alert">
                Wait for a current project snapshot before assigning.
              </span>
            )}
            {moveBrief.blocked && (
              <span className="rd-warn" role="status">
                {owner ? 'Check the shared context above.' : 'Source agent unavailable.'}
              </span>
            )}
            {busy && (
              <span className="rd-muted" role="status">
                Saving…
              </span>
            )}
          </Footer>
        </form>
      )}
    </>
  )
}
