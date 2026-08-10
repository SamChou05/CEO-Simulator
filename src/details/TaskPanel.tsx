import { Activity, useState } from 'react'
import {
  ArrowUp,
  Check,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  ClipboardList,
  Clock3,
  GitBranch,
  Network,
  Pencil,
  Play,
  RefreshCw,
  Send,
  Square,
} from 'lucide-react'
import { PolicyReceipt, policyDraft } from './LeadPolicy'
import { DecisionRequirements } from '../decision-gates'
import { OpenWorker, ThreadList, Checkout } from './AgentRows'
import { RecoveryOption } from './RecoveryOption'
import { holdsQuestion, liveStop } from './StopReview'
import { LinkedChecks } from '../preview/LinkedChecks'
import { ResultLinks } from './ResultLinks'
import { AttemptHistory } from '../TaskEvidence'
import { Proposal } from './Proposal'
import { Reference } from './Reference'
import { TaskChecks } from '../checks/TaskChecks'
import { deliveryLabel } from '../messageDelivery'
import { useTaskDraft } from '../useTaskDraft'
import { delegatedWait } from '../attention/delegatedWait.mjs'
import { by as byId, label as name } from '../model'
import { gateAction, workGate } from '../attention/workGate.mjs'
import { usePanel } from './context'
import { Rich, Head, Block, Missing } from './Panel'
import { TaskForm } from './TaskForm'
import { moveRequest } from './moveRequest'
import { active, done, Status, TaskRow, Delegation, resumeTarget } from './TaskRows'

export function TaskPanel() {
  const { p, panel, parentPanel, run, act, open, close, busy } = usePanel()
  const t = p.tasks.find((x) => x.id === panel.id)
  const parent = p.tasks.find((x) => x.id === (t ? t.parent : panel.source))
  const [edit, setEdit] = useState<{ checkedStop?: string } | null>(
    !panel.id || panel.tab === 'edit' ? {} : null,
  )
  const [review, setReview] = useState<{ intent: 'move' | 'cancel'; target: string }>()
  const [stopHeld, setStopHeld] = useState(false)
  const actionsBlocked = busy || stopHeld
  // A diff can describe uncommitted files found in this checkout only.
  // An unusual filename may be unsafe in comma-separated scope. The
  // reference still belongs to its source checkout when that field is empty.
  const gitReview = panel.evidenceKind === 'review'
  const checkout = panel.file || gitReview ? { owner: byId(p, panel.worker), review: gitReview } : undefined
  const people = p.workers.filter(
    (x) =>
      !x.archived &&
      x.id !== parent?.worker &&
      (!checkout || (x.cwd || p.cwd) === (checkout.owner?.cwd || p.cwd)),
  )
  const copy = p.tasks.find((x) => x.id === panel.task)
  const source = t || copy
  const github = t?.github || panel.github
  const draft = panel.reviewDraft
  const excerpt = !!(panel.file && panel.contextDraft && !draft && parentPanel?.kind !== 'git')
  // Keep one draft for both the assignee selector and the form. Edit
  // reloads the current assignment once, then live updates leave it intact.
  const form = useTaskDraft(parentPanel, panel, {
    worker: panel.previewCheck
      ? panel.worker || ''
      : t?.worker || panel.worker || copy?.worker || people[0]?.id || '',
    deps: t?.deps || [],
    codeDeps: t?.codeDeps || [],
    decisionRefs: t?.decisionRefs || [],
    acceptedRefs: t?.decisionRefs || [],
    assignmentVersion: t?.assignmentVersion,
    github,
    fileEvidence: panel.fileEvidence,
    evidence: source
      ? !t && (source.evidence?.kind === 'result' || source.evidence?.kind === 'finding')
        ? undefined
        : source.evidence
      : panel.evidenceKind === 'reply'
        ? panel.replySource && panel.contextDraft
          ? { kind: 'reply', text: panel.contextDraft, edited: false, source: panel.replySource }
          : undefined
        : panel.evidenceKind &&
            panel.evidenceKind !== 'result' &&
            panel.evidenceKind !== 'finding' &&
            panel.contextDraft
          ? { kind: panel.evidenceKind, text: panel.contextDraft, edited: false }
          : undefined,
    linked: !!github,
    requireCheck: !!source?.requireCheck,
    checkGeneration: t?.checkGeneration ?? null,
    policy: policyDraft(source),
    delegate: false,
    planOnly: !!source?.planOnly,
    content: {
      title:
        source?.title ||
        draft?.title ||
        (gitReview ? 'Review Git changes' : panel.file && !excerpt ? 'Review changes to ' + panel.file : ''),
      context: source?.context || draft?.context || (!panel.evidenceKind && panel.contextDraft) || '',
      files: source?.files || draft?.files || panel.file || '',
      expected: source?.expected || draft?.expected || '',
      review: source ? !!source.review : !!p.defaultReview,
    },
  })
  if (panel.id && !t) return <Missing />
  const activeStop =
    t && p.issues.find((i) => !i.closed && i.stop?.active && i.task === t.id && i.worker === t.worker)?.id
  if (edit) {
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
  if (!t) return <Missing />

  const { worker, setWorker } = form
  const assigned = people.find((w) => w.id === worker)
  const needsLead = form.planOnly && !assigned?.lead
  const gate = workGate(p, t)
  const shared = !gate?.direct && delegatedWait(p, t)
  // These requests have dedicated controls below. Avoid linking back to
  // this same task or repeating an issue shown in the delegation section.
  const inline =
    gate &&
    (gate.direct
      ? gate.issue.kind === 'check' || gate.issue.kind === 'decision change' || !!gate.issue.proposalId
      : p.tasks.some((child) => child.parent === t.id && child.id === gate.issue.task))
  const action = !shared && gate && !inline && gateAction(p, gate)
  // The exchange review and the original question have different targets.
  // Keep the recipient and individual message visible while delivery is held.
  const peers = p.messages.filter(
    (m) =>
      m.task === t.id && m.from === t.worker && m.kind === 'question' && m.state !== 'acted' && !m.dismissed,
  )
  const deps = p.tasks.filter((v) => t.deps.includes(v.id) && v.parent !== t.id)
  const checking = t.checkRuns?.at(-1)?.status === 'running'
  const owner = byId(p, t.worker)
  const turn = owner?.run
  const stopping = turn?.task === t.id && !!turn.stop
  const stopIssue = stopping && p.issues.find((issue) => issue.id === turn.stopIssue && liveStop(p, issue))
  const target = {
    id: t.id,
    expectedWorker: t.worker,
    expectedAssignmentVersion: t.assignmentVersion,
    expectedStatus: t.status,
    expectedTurnId: turn?.task === t.id ? (turn.turn ?? null) : null,
  }
  const reviewed = JSON.stringify(target)
  const changed = !!review && review.target !== reviewed
  // Do not revive an earlier cancellation or agent selection when the
  // stop check finishes. Other assignment changes still need a notice.
  if (review && (stopping || stopHeld)) {
    if (review.intent === 'move') setWorker(t.worker)
    setReview(undefined)
  } else if (changed && review.target) setReview({ ...review, target: '' })
  const destinations = t.planOnly ? people.filter((w) => w.lead) : people
  const moving = review?.intent === 'move' && !changed
  const cancel = review?.intent === 'cancel' && !changed

  const editable = !checking && !active(t) && !done(t)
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
        detail={p.demo ? 'Demo · ' + p.name : p.name}
        actions={
          <>
            <button className="rd-btn rd-mini" onClick={() => open({ kind: 'task', task: t.id })}>
              Reuse task
            </button>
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
        <div className="rd-inline rd-space">
          <OpenWorker id={t.worker} />
          <Status task={t} />
        </div>
        <h3 className="rd-title">{t.title}</h3>
        {owner?.queuePaused && (t.status === 'queued' || t.status === 'waiting') && (
          <button className="rd-row rd-callout" onClick={() => open({ kind: 'thread', id: owner.id })}>
            <Clock3 size={15} />
            <span className="rd-fill">{owner.name}’s queue is paused</span>
            <ChevronRight size={14} />
          </button>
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
              <span>{action.hint}</span>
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
        {t.status === 'queued' && !gate && !shared && (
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
        <PolicyReceipt p={p} task={t} />
        <TaskChecks p={p} task={t} act={act} focusRun={panel.tab === 'checks' ? panel.source : undefined} />
        {t.proposal ? (
          <Proposal task={t} />
        ) : t.planOnly ? (
          <span className="rd-muted">Read-only mission planning. Review is required before launch.</span>
        ) : null}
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
                      id: ref.id,
                      previousRevision: ref.revision,
                      revision,
                    })
                  }
                : undefined
            }
          />
        )}
        {!p.demo && t.status === 'waiting' && !!t.codeDeps?.length && (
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
            {t.status === 'waiting' && !!t.codeDeps?.length && (
              <>
                <p>Once the required commits are in this checkout, recheck to start eligible work.</p>
                <button
                  className="rd-btn rd-mini"
                  disabled={busy}
                  onClick={() => run('recheck', { task: t.id })}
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
        {t.review && <span className="rd-muted">Requires your review before dependent tasks can start.</span>}
        {t.files && <Block label="File scope" text={t.files} />}
        {parent && (
          <div className="rd-stack rd-tight">
            <span className="rd-name">Delegated from</span>
            <TaskRow task={parent} person />
          </div>
        )}
        <Delegation task={t} />
        {!!deps.length && (
          <div className="rd-stack rd-tight">
            <span className="rd-name">Prerequisites</span>
            {deps.map((v) => (
              <TaskRow
                task={v}
                key={v.id}
                person
                dependency={t.codeDeps?.includes(v.id) ? 'Requires code' : 'Result only'}
              />
            ))}
          </div>
        )}
        {!done(t) &&
          peers.map((m) => (
            <button className="rd-row" key={m.id} onClick={() => open({ kind: 'message', id: m.id })}>
              <CircleHelp size={15} />
              <span className="rd-fill">
                {p.issues.some((issue) => holdsQuestion(p, issue, m))
                  ? 'Question on hold for'
                  : 'Waiting for'}{' '}
                {name(p, m.to)}
              </span>
              <ChevronRight size={14} />
            </button>
          ))}
        {t.result && (
          <div className="rd-box">
            <span className="rd-name">Result</span>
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
        <AttemptHistory p={p} open={open} attempts={t.attempts} />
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
        {p.messages
          .filter((m) => m.task === t.id && m.kind === 'handoff')
          .map((m) => (
            <button className="rd-row" key={m.id} onClick={() => open({ kind: 'message', id: m.id })}>
              <Network size={15} />
              <span className="rd-fill">
                Handoff to {name(p, m.to)} · {deliveryLabel(m)}
              </span>
              <ChevronRight size={14} />
            </button>
          ))}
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
            {moving && (
              <div className="rd-box">
                <label className="rd-field">
                  Reassign to
                  <select
                    value={!needsLead ? assigned?.id || '' : ''}
                    onChange={(e) => setWorker(e.target.value)}
                  >
                    {(!assigned || needsLead) && (
                      <option value="" disabled>
                        Choose an active agent
                      </option>
                    )}
                    <ThreadList workers={destinations} />
                  </select>
                </label>
                {active(t) && (
                  <p className="rd-muted">This interrupts the current assignment before it moves.</p>
                )}
                <button
                  className="rd-primary"
                  disabled={actionsBlocked || !assigned || needsLead || t.worker === worker}
                  onClick={() => run('reassign', { ...target, worker }, close)}
                >
                  Reassign task
                </button>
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
                {!t.handoff && destinations.some((w) => w.id !== t.worker) && (
                  <button
                    className="rd-btn rd-mini"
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
                {['failed', 'interrupted'].includes(t.status) && (
                  <button
                    className="rd-primary rd-mini"
                    disabled={actionsBlocked}
                    onClick={() => run('resume', { id: t.id, ...resumeTarget(t) }, close)}
                  >
                    <Play size={13} />
                    Resume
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
