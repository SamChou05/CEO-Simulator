import { UpdateAddress } from './UpdateAddress'
import { hasRecoveryDecision } from '../../server/accounts/routing.mjs'
import { turnAccounts } from '../TurnSettings'
import { loginChange } from '../work/loginChange.mjs'
import { moveEndpoint } from './moveEndpoint'
import { turnAccount } from '../work/threadAccount'
import { Activity, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUp,
  Check,
  ChevronRight,
  CircleAlert,
  ClipboardList,
  Clock3,
  GitBranch,
  Workflow as TaskMapIcon,
  Pencil,
  Play,
  RefreshCw,
  Send,
  Square,
} from 'lucide-react'
import { hasDelegatedReview } from './prerequisites'
import { SubagentReceipt } from './Subagents'
import { PolicyReceipt, policyDraft } from './LeadPolicy'
import { decisionBlocks, decisionRefs } from '../../server/decision-gates.mjs'
import { DecisionRequirements } from '../decision-gates'
import { OpenWorker, ThreadList, Checkout, EffortHold, policyEffort } from './AgentRows'
import { RecoveryOption } from './RecoveryOption'
import { liveStop, pausedMove, PausedMoveNotice } from './StopReview'
import { LinkedChecks } from '../preview/LinkedChecks'
import { ResultLinks } from './ResultLinks'
import { GoalUsage } from './GoalUsage'
import { ReviewHistory } from './ReviewHistory'
import { PendingRevision } from './PendingRevision'
import { accountId } from '../../server/accounts/routing.mjs'
import { pendingRevision } from '../../server/revision-input.mjs'
import { canLeaveQueued } from '../../server/move-note.mjs'
import { moveSourceAttempt } from '../../server/move-source.mjs'
import { AttemptHistory } from '../TaskEvidence'
import { Proposal } from './Proposal'
import { Reference } from './Reference'
import { TaskChecks } from '../checks/TaskChecks'
import { TaskCorrespondence } from './TaskCorrespondence'
import { useTaskDraft } from '../useTaskDraft'
import { delegatedWait } from '../attention/delegatedWait.mjs'
import { by as byId } from '../model'
import { startedRuns } from '../work/startedRuns'
import { attemptReceipts } from '../deferredAttachments'
import { unique } from '../records'
import { workSignals } from '../overview/waits.mjs'
import type { DecisionRef, Task, Worker } from '../types'
import { gateAction, workGate } from '../attention/workGate.mjs'
import { AssignmentIdentity } from './AssignmentIdentity'
import { ProjectName } from '../ProjectName'
import { usePanel, useProjectTag } from './context'
import { useReplyDismissal } from './ReplyDismissal'
import { Rich, Head, Block, Missing } from './Panel'
import { TaskInputs } from './TaskInputs'
import { TaskPath } from './TaskPath'
import { TaskForm } from './TaskForm'
import { currentDraftProject } from '../taskDraftScope'
import { initialChoice } from './taskUpdateChoice'
import { CommitFiles, type CommitChoice } from './MoveCheckout'
import { moveRequest } from './moveRequest'
import { reviewQueue, type QueueFilter } from './MoveDeferred'
import { TaskQueuePause } from './ResumeQueue'
import { useResumeOutcomes } from './MoveOutcomes'
import { MoveAdvicePanel } from './MoveAdvicePanel'
import { useMoveBrief } from './MoveBrief'
import { currentDestination, type Destination, moveDestination, MoveReview } from './MoveReview'
import { PendingContinuationNote, ReassignAction, ResumeSharing } from './ContinuationNote'
import { reportPicker, type ReportSelection } from './MoveReports'
import { active, done, Status, TaskRow, Delegation, resumeTarget } from './TaskRows'

type TaskReview = {
  compare?: boolean
  intent: 'move' | 'cancel'
  target: string
  destination?: Destination
  refreshId?: string
  commitCleared?: boolean
  commit?: CommitChoice
  reports?: ReportSelection
  queue?: { attempt: string; filter: QueueFilter; previous?: string[] }
  holdFor?: string
}

function moveTarget(t: Task, owner?: Worker) {
  const turn = owner?.run
  return {
    id: t.id,
    expectedWorker: t.worker,
    expectedAssignmentVersion: t.assignmentVersion,
    expectedStatus: t.status,
    expectedTurnId: turn?.task === t.id ? (turn.turn ?? null) : null,
  }
}

export function TaskPanel() {
  const { panel } = usePanel()
  const pin = panel.decisionPin
  if (pin === undefined) return <TaskSession />
  return <PinnedTask key={JSON.stringify([pin?.project, pin?.id, pin?.revision])} />
}

function PinnedTask() {
  const { p, panel, snapshot } = usePanel()
  // Validate once on entry. A later revision belongs in the open draft’s
  // decision chooser, never in its initial selection.
  const [pin] = useState<DecisionRef | undefined>(() => {
    const source = panel.decisionPin
    if (!source || !currentDraftProject(p, panel, snapshot)) return
    try {
      return decisionRefs(p, [source])[0]
    } catch {
      return
    }
  })
  if (!pin)
    return (
      <>
        <Head icon={<ClipboardList size={18} />} title="New task" detail={p.name} />
        <div className="rd-body">
          <p role="alert" className="rd-box rd-callout">
            This decision changed, was withdrawn or cannot be verified in this project. Reopen the project
            brief and choose a current decision.
          </p>
        </div>
      </>
    )
  return <TaskSession initialDecision={pin} />
}

function TaskSession({ initialDecision }: { initialDecision?: DecisionRef }) {
  const { p, snapshot, panel, parentPanel, run, act, open, close, busy, taskMapLink } = usePanel()
  const tag = useProjectTag()
  const t = unique(p.tasks, panel.id)
  const parent = unique(p.tasks, t ? t.parent : panel.source)
  const [edit, setEdit] = useState<{ checkedStop?: string } | null>(
    !panel.id || panel.tab === 'edit' ? {} : null,
  )
  const owner = t && byId(p, t.worker)
  const [review, setReview] = useState<TaskReview | undefined>(() => {
    // A queue may advance while the panel loads. Open once, only for the
    // exact wait the developer clicked. Never carry a recipient into it.
    const request = panel.compareMove
    if (!request || !t || !snapshot || unique(snapshot.projects, request.project) !== p) return
    const row = workSignals([p], Date.now(), snapshot).find((r) => r.compare?.id === t.id)
    const current = row?.compare?.compareMove
    if (!current || JSON.stringify(current) !== JSON.stringify(request)) return
    return { intent: 'move', target: JSON.stringify([p.id, moveTarget(t, owner)]), compare: true }
  })
  const [visibleCommits, setVisibleCommits] = useState<string[]>([])
  const choice = review?.commit
  const staleCommit = !!choice && !visibleCommits.includes(choice.binding)
  const history = useRef<HTMLDivElement>(null)
  // A linked report opens its original run once, even after reassignment.
  // Never jump to the latest attempt when a historical reference goes stale.
  const start = panel.startedEvent
  const report =
    panel.tab !== 'attempt' || !panel.source
      ? undefined
      : !start
        ? attemptReceipts(p).confirmed(panel.source)
        : start.project === p.id && snapshot && unique(snapshot.projects, p.id) === p && panel.expectedRun
          ? startedRuns(p)({ ...start, ref: panel.id, worker: panel.worker, startedAttempt: panel.source })
          : undefined
  const reportTarget =
    report &&
    report.task === t &&
    report.attempt.worker === panel.worker &&
    (start || report.attempt.status === 'completed') &&
    (panel.expectedRun === undefined ||
      (panel.expectedRun.turn === report.attempt.turn &&
        panel.expectedRun.accountId === accountId(report.attempt)))
      ? report.attempt.id
      : undefined
  const openedReport = useRef(false)
  useLayoutEffect(() => {
    if (!reportTarget) {
      openedReport.current = false
      return
    }
    if (openedReport.current) return
    openedReport.current = true
    const item = history.current?.querySelector<HTMLElement>(
      '[data-attempt="' + CSS.escape(reportTarget) + '"]',
    )
    const details = item?.closest('details')
    if (!item || !details) return
    details.open = true
    item.focus({ preventScroll: true })
    item.scrollIntoView({ block: 'start' })
  }, [reportTarget])
  const recipient = useRef<HTMLSelectElement>(null)
  const [stopHeld, setStopHeld] = useState(false)
  const actionsBlocked = busy || stopHeld
  const resume = useResumeOutcomes(edit ? undefined : t)
  const moveTask = review?.intent === 'move' ? t : undefined
  const pin = review?.destination
  const dismissal = useReplyDismissal(moveTask, pin)
  const focusChoice = useRef<string | undefined>(undefined)
  // Let the review lay out first. A long list can leave the selector far
  // above the viewport, especially when a shared checkout has no review card.
  useLayoutEffect(() => {
    const id = focusChoice.current
    focusChoice.current = undefined
    if (!id || id !== pin?.id || recipient.current?.value !== id) return
    recipient.current.focus({ preventScroll: true })
    recipient.current.scrollIntoView({ block: 'start' })
  }, [pin])
  const sourceAttempt = moveTask?.assignmentVersion && owner ? moveSourceAttempt(p, moveTask) : undefined
  const noteAttempt = pin?.missionVersion && pin.id !== t?.worker ? sourceAttempt : undefined
  const moveBrief = useMoveBrief(
    moveTask,
    pin?.id,
    moveTask?.decisionRefs,
    noteAttempt
      ? {
          checked: review?.holdFor === noteAttempt,
          disabled: actionsBlocked,
          change: (checked) =>
            setReview((current) => current && { ...current, holdFor: checked ? noteAttempt : undefined }),
        }
      : undefined,
  )
  // A diff can describe uncommitted files found in this checkout only.
  // An unusual filename may be unsafe in comma-separated scope. The
  // reference still belongs to its source checkout when that field is empty.
  const gitReview = panel.evidenceKind === 'review'
  const checkout = panel.file || gitReview ? { owner: byId(p, panel.worker), review: gitReview } : undefined
  const profiles = turnAccounts(snapshot)
  const recovery = hasRecoveryDecision(p, t)
  const changedLogins = new Map<string, Worker>()
  function canReceive(agent: Worker) {
    if (t && agent.id === t.worker) return true
    if (owner?.provider === 'claude' || (t && agent.provider === 'claude')) return false
    const binding = turnAccount(agent, profiles)
    if (recovery && snapshot && !binding.profile) return false
    // A changed login blocks a move, even if the CLI reports a connection.
    // Keep the current owner so work can still move away from that account.
    if (t && !p.demo && binding.profile?.accountChanged) {
      if (!t.planOnly || agent.lead) changedLogins.set(binding.profile.id, agent)
      return false
    }
    return !binding.mismatch && !binding.ambiguous
  }
  const people = p.workers.filter(
    (x) =>
      !x.archived &&
      x.id !== parent?.worker &&
      (!checkout ||
        (x.modules?.sandbox !== 'no-checkout' && (x.cwd || p.cwd) === (checkout.owner?.cwd || p.cwd))) &&
      canReceive(x),
  )
  const copy = unique(p.tasks, panel.task)
  const source = t || copy
  const github = t?.github || panel.github
  const draft = panel.reviewDraft
  const feedback = t && pendingRevision(p, t)
  const excerpt = !!(panel.file && panel.contextDraft && !draft && parentPanel?.kind !== 'git')
  // Editing and reassignment are independent. A cancelled move must
  // never preselect a different assignee in the editor or on a later move.
  const form = useTaskDraft(parentPanel, panel, p, snapshot, {
    completionUpdate: initialChoice(p, t),
    worker: panel.previewCheck
      ? panel.worker || ''
      : t?.worker || panel.worker || copy?.worker || people[0]?.id || '',
    deps: t?.deps || [],
    codeDeps: t?.codeDeps || [],
    decisionRefs: initialDecision ? [initialDecision] : t?.decisionRefs || [],
    acceptedRefs: t?.decisionRefs || [],
    assignmentVersion: t?.assignmentVersion,
    revision: feedback ? { original: feedback, text: feedback, goalOnly: false } : undefined,
    github,
    fileEvidence: panel.fileEvidence,
    evidence: source
      ? !t &&
        (source.evidence?.kind === 'result' ||
          source.evidence?.kind === 'finding' ||
          source.evidence?.kind === 'handoff' ||
          source.evidence?.kind === 'check')
        ? undefined
        : source.evidence
      : panel.evidenceKind === 'reply'
        ? panel.replySource && panel.contextDraft
          ? { kind: 'reply', text: panel.contextDraft, edited: false, source: panel.replySource }
          : undefined
        : panel.evidenceKind &&
            panel.evidenceKind !== 'result' &&
            panel.evidenceKind !== 'finding' &&
            panel.evidenceKind !== 'handoff' &&
            panel.evidenceKind !== 'check' &&
            panel.contextDraft
          ? { kind: panel.evidenceKind, text: panel.contextDraft, edited: false }
          : undefined,
    linked: !!github,
    requireCheck: !!source?.requireCheck,
    checkGeneration: t?.checkGeneration ?? null,
    policy: policyDraft(p, source, panel.task),
    delegate: false,
    planOnly: !!source?.planOnly || panel.firstDraft?.handoff.source.mode === 'lead',
    content: {
      title:
        source?.title ||
        panel.firstDraft?.title ||
        draft?.title ||
        (gitReview ? 'Review Git changes' : panel.file && !excerpt ? 'Review changes to ' + panel.file : ''),
      context: source?.context || draft?.context || (!panel.evidenceKind && panel.contextDraft) || '',
      files: source?.files || draft?.files || panel.file || '',
      expected: source?.expected || panel.firstDraft?.expected || draft?.expected || '',
      review: source ? !!source.review : (panel.firstDraft?.review ?? !!p.defaultReview),
    },
  })
  if (panel.id && !t) return <Missing />
  const activeStop =
    t && p.issues.find((i) => !i.closed && i.stop?.active && i.task === t.id && i.worker === t.worker)?.id
  if (edit && !t?.subagentGrant?.lead && (!t || owner?.provider !== 'claude')) {
    const editor = <TaskForm task={t} parent={parent} people={people} checkout={checkout} form={form} />
    if (!t) return editor
    // Another tab can discover activity after the user begins an owner edit.
    // Keep the form and its draft mounted while checking the original turn.
    const recheck = activeStop && activeStop !== edit.checkedStop
    return (
      <>
        <Activity mode={recheck ? 'hidden' : 'visible'}>{editor}</Activity>
        {recheck && (
          <>
            <Head icon={<Pencil size={16} />} title="Edit task" detail={p.name} />
            <div className="rd-body">
              <strong>{t.title}</strong>
              <p>Your edits stay in this panel while you check the previous turn.</p>
              <RecoveryOption task={t} onHold={setStopHeld} held />
              <button
                className="rd-primary"
                disabled={actionsBlocked}
                onClick={() => setEdit({ checkedStop: activeStop })}
              >
                Continue editing
              </button>
            </div>
          </>
        )}
      </>
    )
  }
  if (start && !reportTarget)
    return (
      <>
        <Head icon={<ClipboardList size={18} />} title="Task details" detail={p.name} />
        <div className="rd-body">
          <p role="alert" className="rd-warn">
            The linked attempt is unavailable.
          </p>
        </div>
      </>
    )
  if (!t) return <Missing />

  const gate = workGate(p, t)
  // A peer can be holding this assignment's question. Only suppress the
  // link when the owner shown here has the actual policy alert.
  const policyGate = gate?.direct && gate.issue.kind === 'effort' && gate.issue.worker === t.worker
  const shared = !gate?.direct && delegatedWait(p, t)
  // These requests have dedicated controls below. Avoid linking back to
  // this same task or repeating an issue shown in the delegation section.
  const inline =
    gate &&
    (gate.direct
      ? policyGate ||
        gate.issue.kind === 'check' ||
        gate.issue.kind === 'decision change' ||
        !!gate.issue.proposalId
      : p.tasks.some((child) => child.parent === t.id && child.id === gate.issue.task))
  const action = !shared && gate && !inline && gateAction(p, gate)
  const finalRunning =
    gate?.direct && gate.issue.kind === 'review' && gate.issue.checkRuns?.at(-1)?.status === 'running'
  const checking = finalRunning || t.checkRuns?.at(-1)?.status === 'running'
  const effortHold =
    owner && (t.status === 'queued' || t.status === 'waiting') ? policyEffort(p, owner)?.hold : undefined
  const turn = owner?.run
  const stopping = turn?.task === t.id && !!turn.stop
  const stopIssue = stopping && p.issues.find((issue) => issue.id === turn.stopIssue && liveStop(p, issue))
  const target = moveTarget(t, owner)
  const reviewed = JSON.stringify([p.id, target])
  const changed =
    !!review &&
    (review.target !== reviewed ||
      (!!review.holdFor && review.holdFor !== noteAttempt) ||
      (!!review.queue && review.queue.attempt !== noteAttempt))
  const destinations = t.planOnly ? people.filter((w) => w.lead) : people
  const assigned = unique(destinations, pin === null ? undefined : (pin?.id ?? t.worker))
  // Do not revive an earlier cancellation or agent selection when the
  // stop check finishes. Other assignment changes still need a notice.
  if (review && (stopping || stopHeld)) {
    setReview(undefined)
  } else if (changed && review.target) setReview({ ...review, target: '' })
  else if (pin && !currentDestination(pin, assigned)) {
    // Keep only the ID across a profile refresh. A missing or ambiguous
    // recipient cannot reclaim a draft, even if the same ID reappears.
    setReview({
      ...review,
      destination: null,
      queue: undefined,
      holdFor: undefined,
      refreshId: assigned?.id,
      commit: undefined,
      commitCleared: !!choice || review.commitCleared,
    })
  } else if (review?.refreshId && !unique(destinations, review.refreshId)) {
    setReview({ ...review, refreshId: undefined })
  }
  const repair = t.evidence?.kind === 'check'
  const fixedRepair = !!(t.trackedRepair || t.ciRepair)
  const changedOwner = !p.demo && owner && turnAccount(owner, profiles).profile?.accountChanged
  // Recheck clears waitReason. Dispatch still waits for decision review
  // before it can verify the receiving checkout.
  const commitNeedsDecision =
    !p.demo && t.status === 'waiting' && t.moveCommit && decisionBlocks(p, t).length > 0
  const commitOwnerUnavailable =
    !!t.moveCommit && (!owner?.missionVersion || !!owner.threadAccountMismatch || !!changedOwner)
  const boundRecipient =
    !!t.moveCommit || !!t.handoff || t.evidence?.kind === 'handoff' || repair || fixedRepair
  const paused = !!pausedMove(p, t)
  const canReassign = !t.subagentGrant?.lead && !boundRecipient && destinations.some((w) => w.id !== t.worker)
  const heldDestination = changedLogins.values().next().value
  const moving = review?.intent === 'move' && !changed && !boundRecipient
  // The destination selector creates a new review. Keep the choice through
  // queue updates only for the reviewed recipient and exact Relay attempt.
  const queueChoice =
    noteAttempt && assigned && canLeaveQueued(t)
      ? reviewQueue(p, t, assigned, review?.queue?.filter, actionsBlocked, (filter) =>
          setReview((current) => {
            if (!current) return
            // Toggling skip off must not widen a reviewed subset to every arrival.
            const prior = current.queue
            const previous = filter === 'skip' && Array.isArray(prior?.filter) ? prior.filter : undefined
            const next = filter ?? prior?.previous
            return { ...current, queue: next ? { attempt: noteAttempt, filter: next, previous } : undefined }
          }),
        )
      : undefined
  const queueBlocked = !!review?.queue && (!queueChoice || queueChoice.stale || !queueChoice.filter?.length)
  const results = moving
    ? reportPicker(p, t, noteAttempt, assigned, review.reports, actionsBlocked, (reports) =>
        setReview((current) => current && { ...current, reports }),
      )
    : undefined
  const cancel = review?.intent === 'cancel' && !changed

  const editable =
    !t.subagentGrant?.lead &&
    !fixedRepair &&
    owner?.provider !== 'claude' &&
    !checking &&
    !active(t) &&
    !done(t)
  const receipt =
    t.status === 'completed' &&
    p.issues.find(
      (issue) =>
        issue.task === t.id &&
        issue.worker === t.worker &&
        issue.kind === 'review' &&
        issue.closed === 'Accept result' &&
        issue.acceptance,
    )
  const queue = p.tasks.filter((x) => x.worker === t.worker && x.status === 'queued')
  const reserved = queue.some((x) => x.id === turn?.task)
  return (
    <>
      <Head
        icon={<ClipboardList size={18} />}
        title="Task details"
        detail={tag ? <ProjectName name={p.name} tag={tag} /> : p.demo ? 'Demo · ' + p.name : p.name}
        actions={
          <>
            {!repair && !fixedRepair && (
              <button className="rd-btn rd-mini" onClick={() => open({ kind: 'task', task: t.id })}>
                Reuse task
              </button>
            )}
            {editable && (
              <button
                className="rd-btn rd-mini"
                disabled={actionsBlocked}
                onClick={() => {
                  form.reload()
                  setEdit({ checkedStop: activeStop })
                }}
              >
                <Pencil size={13} />
                Edit
              </button>
            )}
          </>
        }
      />
      <div className="rd-body">
        <div className="rd-inline rd-space rd-wrap">
          <OpenWorker id={t.worker} />
          <Status task={t} />
        </div>
        <h3 className="rd-title">{t.title}</h3>
        <AssignmentIdentity task={t} />
        {paused && <PausedMoveNotice unavailable={!canReassign || checking || stopHeld} />}
        {effortHold && <EffortHold reason={effortHold} />}
        {owner?.queuePaused && (t.status === 'queued' || t.status === 'waiting') && (
          <TaskQueuePause worker={owner} task={t} />
        )}
        {github && (
          <button
            className="rd-link rd-wrap"
            type="button"
            onClick={() => open({ kind: 'github', github, worker: t.worker })}
          >
            <GitBranch size={14} />
            Open {github.repo} · {github.kind === 'pr' ? 'PR' : 'Issue'} #{github.number}
            <ChevronRight size={14} />
          </button>
        )}
        {action && (
          <button className="rd-row rd-callout" onClick={() => open(action.panel)}>
            <CircleAlert size={15} />
            <span className="rd-fill rd-stack rd-tight">
              <span className="rd-name">{action.label}</span>
              <span>
                {finalRunning ? 'Final check running. Open the review to inspect or stop it.' : action.hint}
              </span>
            </span>
            <ChevronRight size={14} />
          </button>
        )}
        {shared && (
          <button className="rd-row" title="Open blocking task" onClick={() => open(shared.panel)}>
            <Clock3 size={15} />
            <span className="rd-fill rd-stack rd-tight">
              <span className="rd-name">{shared.text}</span>
              <span>{shared.blocker.title}</span>
              <span className="rd-muted">Relay will check again automatically.</span>
            </span>
            <ChevronRight size={14} />
          </button>
        )}
        {t.status === 'queued' && (!gate || policyGate) && !shared && (
          <div className="rd-inline rd-wrap rd-box">
            <Clock3 size={15} />
            <span className="rd-fill">
              Queue position {queue.indexOf(t) + 1} of {queue.length}
            </span>
            {reserved ? (
              <span className="rd-muted">Checking prerequisites before start</span>
            ) : (
              queue[0] !== t && (
                <button
                  className="rd-btn rd-mini"
                  disabled={busy}
                  onClick={() => run('moveQueued', moveRequest(t, queue, 1))}
                >
                  <ArrowUp size={14} />
                  Move to front
                </button>
              )
            )}
          </div>
        )}
        {byId(p, t.worker) && <Checkout worker={byId(p, t.worker)!} />}
        {t.trackedRepair && (
          <span className="rd-muted">
            Tracked PR repair · One approved turn. The owner and assignment are fixed. Review the result
            before publishing any changes.
          </span>
        )}
        <PolicyReceipt p={p} task={t} />
        <SubagentReceipt task={t} />
        {!p.demo && !done(t) && !t.requireCheck && t.checkAfterDelegation === true && (
          <span className="rd-muted">
            <strong>Check after delegation</strong> ·{' '}
            {hasDelegatedReview(p.tasks, t)
              ? 'No check required for this review. New delegated work will require a check.'
              : 'If the lead delegates, review waits for a passing check. No command runs automatically.'}
          </span>
        )}
        <TaskChecks
          p={p}
          task={t}
          act={act}
          open={open}
          focusRun={panel.tab === 'checks' ? panel.source : undefined}
        />
        {t.proposal ? (
          <Proposal task={t} />
        ) : t.planOnly ? (
          <span className="rd-muted">Read-only mission planning. Review is required before launch.</span>
        ) : null}
        {commitNeedsDecision && !t.waitReason && (
          <p role="status" className="rd-muted">
            Commit verification pending. After you resolve the required decisions, work can start once Relay
            verifies the commit and its files.
          </p>
        )}
        {!(t.proposal && t.status === 'blocked') && (
          <DecisionRequirements
            p={p}
            task={t}
            open={open}
            busy={busy}
            onConfirm={
              editable
                ? (ref, revision) => {
                    run('confirmDecision', {
                      task: t.id,
                      expectedAssignmentVersion: t.assignmentVersion,
                      id: ref.id,
                      previousRevision: ref.revision,
                      revision,
                    })
                  }
                : undefined
            }
          />
        )}
        {t.moveCommit && !done(t) && (
          <section className="rd-box rd-stack rd-tight" aria-label="Required commit">
            <strong>
              Required before the next attempt · <bdi>{t.moveCommit.branch}</bdi>
            </strong>
            <code className="rd-copy">{t.moveCommit.revision}</code>
            <CommitFiles changes={t.moveCommit} />
            <p>
              Integrate this commit in the receiving checkout and keep it clean. Relay verifies the commit and
              its files before starting. Use Edit to remove this requirement or change agents.
            </p>
          </section>
        )}
        {!p.demo && t.status === 'waiting' && (!!t.codeDeps?.length || !!t.moveCommit) && (
          <button
            type="button"
            className="rd-btn"
            onClick={() => open({ kind: 'codeReview', tab: 'consumer', id: t.id })}
          >
            <GitBranch size={15} />
            Inspect code prerequisites
          </button>
        )}
        {(t.waitReason || (!gate && t.status === 'waiting' && !!t.codeDeps?.length)) && (
          <div className="rd-box rd-callout">
            <span className="rd-name rd-inline">
              <Clock3 size={15} />
              Waiting for prerequisites
            </span>
            <span>
              {t.waitReason ||
                'Relay will check for the required commits when all prerequisite tasks finish.'}
            </span>
            {t.status === 'waiting' && (!!t.codeDeps?.length || !!t.moveCommit) && (
              <>
                <p>
                  {commitNeedsDecision
                    ? 'You can request a recheck now. Relay waits for decision review before verifying the commit.'
                    : 'Once the required commits are in this checkout, recheck to start eligible work.'}
                </p>
                {commitOwnerUnavailable && (
                  <p role="status">
                    {changedOwner ? loginChange.help : 'Refresh the receiving agent before rechecking code.'}
                  </p>
                )}
                <button
                  className="rd-btn rd-mini"
                  disabled={busy || checking || !!turn?.checking || commitOwnerUnavailable}
                  onClick={() =>
                    run('recheck', {
                      task: t.id,
                      ...(t.moveCommit && {
                        expectedAssignmentVersion: t.assignmentVersion,
                        expectedOwner: owner?.missionVersion,
                      }),
                    })
                  }
                >
                  <RefreshCw size={14} />
                  Recheck code
                </button>
              </>
            )}
          </div>
        )}
        {t.evidence?.kind !== 'result' && <Reference evidence={t.evidence} />}
        {t.context && <Block label="Context" text={t.context} />}
        {t.expected && <Block label="Expected result" text={t.expected} />}
        <UpdateAddress task={t} moving={moving} />
        <PendingRevision task={t} />
        {!moving && !cancel && <TaskInputs key={t.id} task={t} />}
        <PendingContinuationNote task={t} reviewGuidance={!moving && !cancel} />
        {t.review && <span className="rd-muted">Requires your review before dependent tasks can start.</span>}
        {t.files && <Block label="File scope" text={t.files} />}
        {parent && (
          <div className="rd-stack rd-tight">
            <span className="rd-name">Delegated from</span>
            <TaskRow task={parent} person />
          </div>
        )}
        <Delegation task={t} />
        <TaskPath task={t} highlighted={action ? gate?.issue.id : undefined} />
        {t.result && (
          <div className="rd-box">
            <span className="rd-name">{start ? 'Current task result' : 'Result'}</span>
            <Rich text={t.result} />
            {receipt && (
              <button
                type="button"
                className="rd-link"
                onClick={() => open({ kind: 'issue', id: receipt.id })}
              >
                View review receipt <ChevronRight size={14} />
              </button>
            )}
          </div>
        )}
        {!p.demo && t.status === 'completed' && !t.planOnly && t.attempts?.length ? (
          <button
            type="button"
            className="rd-btn"
            onClick={() => open({ kind: 'codeReview', tab: 'producer', id: t.id })}
          >
            <GitBranch size={15} />
            Inspect code destinations
          </button>
        ) : null}
        <LinkedChecks p={p} task={t} open={open} />
        <ResultLinks task={t} />
        <ReviewHistory task={t} />
        {panel.tab === 'attempt' && !reportTarget && (
          <p role={panel.expectedRun ? 'alert' : 'status'} className="rd-warn">
            The linked attempt is unavailable.
          </p>
        )}
        {!!t.attempts?.length && (
          <div ref={history} key={panel.expectedRun && !reportTarget ? 'unavailable' : 'history'}>
            <AttemptHistory
              p={p}
              open={open}
              attempts={t.attempts}
              commandTask={t.id}
              moving={moving}
              linkedStart={start && reportTarget}
            />
          </div>
        )}
        {!p.demo && <GoalUsage key={JSON.stringify([p.id, t.id])} taskId={t.id} />}
        <RecoveryOption task={t} onHold={setStopHeld} held={stopHeld} />
        {t.status === 'completed' && t.result && !byId(p, t.worker)?.archived && (
          <button
            className="rd-btn"
            onClick={() => open({ kind: 'message', worker: t.worker, tab: 'handoff', task: t.id })}
          >
            <Send size={14} />
            Hand off result
          </button>
        )}
        {taskMapLink && !moving && !busy && (
          <button type="button" key={taskMapLink.key} className="rd-btn" onClick={taskMapLink.open}>
            <TaskMapIcon size={15} aria-hidden />
            {taskMapLink.follow ? 'Follow messages on Map' : 'Replay messages on Map'}
            {taskMapLink.clearMission && ' · All missions'}
          </button>
        )}
        <TaskCorrespondence task={t} moving={moving} />
        {stopping && (
          <div className="rd-box" role="status">
            {stopIssue ? (
              <>
                Codex hasn’t confirmed the stop.
                <button className="rd-btn" onClick={() => open({ kind: 'issue', id: stopIssue.id })}>
                  Review stop
                </button>
              </>
            ) : (
              'Waiting for Codex to confirm the stop'
            )}
          </div>
        )}
        {!stopping && !done(t) && !checking && !(t.proposal && t.status === 'blocked') && (
          <div className="rd-stack">
            {changed && (
              <span role="status" className="rd-muted">
                The assignment changed. Review it again.
              </span>
            )}
            {heldDestination &&
              !boundRecipient &&
              (moving || !canReassign) &&
              review?.intent !== 'cancel' && (
                <p className="rd-warn" role="status">
                  {loginChange.label} ·{' '}
                  {changedLogins.size === 1 ? (
                    <bdi>{moveEndpoint(p, snapshot, heldDestination).account}</bdi>
                  ) : (
                    changedLogins.size + ' accounts'
                  )}{' '}
                  unavailable for reassignment. {loginChange.help}
                </p>
              )}
            {moving && (
              <div className="rd-box">
                <label className="rd-field">
                  Reassign to
                  <select
                    ref={recipient}
                    style={{ scrollMarginBlockStart: 'clamp(115px, 20dvh, 160px)' }}
                    autoFocus
                    disabled={actionsBlocked}
                    value={assigned?.id || ''}
                    onChange={(event) => {
                      const next = unique(destinations, event.target.value)
                      setReview({
                        intent: 'move',
                        target: reviewed,
                        destination: moveDestination(next),
                        reports: review.reports,
                        commit: choice,
                        commitCleared: review.commitCleared,
                      })
                    }}
                  >
                    {!assigned && (
                      <option value="" disabled>
                        Choose an active agent
                      </option>
                    )}
                    <ThreadList workers={destinations} />
                  </select>
                </label>
                {pin === undefined &&
                  !checkout &&
                  !actionsBlocked &&
                  !!p.accountRecommendations?.order.length && (
                    <MoveAdvicePanel
                      startOpen={review.compare}
                      task={t}
                      choose={(worker) => {
                        if (worker.id === t.worker || unique(destinations, worker.id) !== worker) return
                        focusChoice.current = worker.id
                        setReview({ intent: 'move', target: reviewed, destination: moveDestination(worker) })
                      }}
                    />
                  )}
                {pin === null && (
                  <p className="rd-warn" role="status">
                    The destination changed. Choose an agent again.
                  </p>
                )}
                {owner && assigned && owner.id !== assigned.id && (
                  <MoveReview
                    task={t}
                    from={owner}
                    to={assigned}
                    pendingReplies={dismissal.panel}
                    sharedBrief={moveBrief.panel}
                    results={results}
                    queueChoice={queueChoice}
                    history={history}
                    picker={{
                      choice,
                      visible: setVisibleCommits,
                      choose: (commit) =>
                        setReview((current) => current && { ...current, commit, commitCleared: false }),
                    }}
                  />
                )}
                {active(t) && (
                  <p className="rd-muted">This interrupts the current assignment before it moves.</p>
                )}
                {t.moveNote && pin && pin.id !== t.worker && (
                  <p className="rd-warn">
                    {t.moveNote.skipDeferred || t.moveNote.onlyDeferred
                      ? 'Reassigning will remove the pending options. The next agent can receive queued messages.'
                      : t.moveNote.holdForBrief === true
                        ? 'Reassigning will remove the pending options, including the guidance pause.'
                        : 'Reassigning will remove the pending continuation note.'}
                  </p>
                )}
                {review.commitCleared && pin && assigned && assigned.id !== t.worker && (
                  <div className="rd-stack rd-tight" role="status">
                    <p className="rd-warn">
                      The agent changed. The commit requirement was cleared. Compare again to choose a commit.
                    </p>
                    <button
                      type="button"
                      className="rd-link"
                      disabled={actionsBlocked}
                      onClick={() => setReview({ ...review, commitCleared: false })}
                    >
                      Continue without a required commit
                    </button>
                  </div>
                )}
                {choice && (
                  <div className="rd-stack rd-tight" role="status">
                    <p className={staleCommit ? 'rd-warn' : 'rd-muted'}>
                      {staleCommit
                        ? 'Commit selection unavailable. Compare again or remove it to continue.'
                        : 'Required commit'}{' '}
                      · <code>{choice.revision.slice(0, 12)}</code>
                    </p>
                    <button
                      type="button"
                      className="rd-link"
                      disabled={actionsBlocked}
                      onClick={() => setReview((current) => current && { ...current, commit: undefined })}
                    >
                      Remove commit selection
                    </button>
                  </div>
                )}
                {review.queue && !queueChoice && (
                  <p className="rd-warn" role="alert">
                    Queue selection unavailable. Choose “Keep assignee” and review the move again.
                  </p>
                )}
                {!owner && moveBrief.blocked && (
                  <p className="rd-warn" role="status">
                    Source agent unavailable. Shared context unverified.
                  </p>
                )}
                <ReassignAction
                  key={JSON.stringify([p.id, reviewed, pin?.id ?? review.refreshId, sourceAttempt])}
                  commitCleared={review.commitCleared}
                  task={t}
                  to={assigned}
                  attempt={noteAttempt}
                  queueFilter={queueChoice?.filter}
                  results={results}
                  disabled={
                    actionsBlocked ||
                    moveBrief.blocked ||
                    dismissal.blocked ||
                    queueBlocked ||
                    staleCommit ||
                    !assigned ||
                    !pin ||
                    t.worker === assigned.id
                  }
                  submit={(moveNote, outcomes) => {
                    if (
                      moveBrief.blocked ||
                      dismissal.blocked ||
                      queueBlocked ||
                      review.commitCleared ||
                      staleCommit ||
                      !pin ||
                      !assigned ||
                      assigned.id === t.worker
                    )
                      return
                    const note = review.holdFor
                      ? { ...moveNote, attempt: review.holdFor, holdForBrief: true }
                      : moveNote
                    const expected = pin.missionVersion ? { expectedOwner: pin.missionVersion } : {}
                    run(
                      'reassign',
                      {
                        ...target,
                        worker: pin.id,
                        ...expected,
                        ...moveBrief.fields,
                        ...dismissal.fields,
                        ...outcomes,
                        ...(note && { moveNote: note }),
                        ...(choice && { moveCommit: choice }),
                      },
                      close,
                    )
                  }}
                />
              </div>
            )}
            {cancel ? (
              <div className="rd-box">
                <span>Cancel this task? Changes already made will stay in the repository.</span>
                <div className="rd-inline">
                  <button className="rd-btn rd-mini" onClick={() => setReview(undefined)}>
                    Keep task
                  </button>
                  <button
                    className="rd-danger rd-mini"
                    disabled={actionsBlocked}
                    onClick={() => run('cancel', target, close)}
                  >
                    Confirm cancellation
                  </button>
                </div>
              </div>
            ) : (
              <div className="rd-inline rd-wrap">
                {!moving && resume.panel}
                {!moving && !t.subagentGrant?.lead && <ResumeSharing task={t} />}
                {(canReassign || moving) && (
                  <button
                    className={paused && !moving ? 'rd-primary rd-mini' : 'rd-btn rd-mini'}
                    disabled={actionsBlocked}
                    onClick={() => setReview(moving ? undefined : { intent: 'move', target: reviewed })}
                  >
                    {moving ? 'Keep assignee' : 'Reassign'}
                  </button>
                )}
                {active(t) && (
                  <button
                    className="rd-btn rd-mini"
                    disabled={busy}
                    onClick={() => run('interrupt', { ...target, worker: t.worker }, close)}
                  >
                    <Square size={12} />
                    Interrupt
                  </button>
                )}
                <button
                  className="rd-link rd-warn"
                  disabled={actionsBlocked}
                  onClick={() => setReview({ intent: 'cancel', target: reviewed })}
                >
                  Cancel task
                </button>
                <span className="rd-fill" />
                {p.demo && t.status === 'working' && (
                  <button
                    className="rd-primary rd-mini"
                    disabled={busy}
                    onClick={() => run('complete', { id: t.id }, close)}
                  >
                    <Check size={14} />
                    Complete demo task
                  </button>
                )}
                {!moving && !t.subagentGrant?.lead && ['failed', 'interrupted'].includes(t.status) && (
                  <button
                    className={paused ? 'rd-btn rd-mini' : 'rd-primary rd-mini'}
                    disabled={actionsBlocked || resume.blocked}
                    onClick={() => run('resume', { id: t.id, ...resumeTarget(t), ...resume.fields }, close)}
                  >
                    <Play size={13} />
                    {paused ? 'Resume with original agent' : 'Resume'}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
}
