import { UpdateAddress } from './UpdateAddress'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowRight,
  Check,
  ChevronRight,
  Folder,
  Inbox,
  Lightbulb,
  Send,
  ShieldQuestion,
} from 'lucide-react'
import { canOmitOverlap } from '../../server/overlap-report.mjs'
import { boundHandoffTask } from '../../server/handoff-evidence.mjs'
import { peerQuestion } from '../work/peerQuestion'
import { threadAccounts, turnAccount } from '../work/threadAccount'
import { inboxQuestions } from '../inboxQuestions'
import { turnAccounts } from '../TurnSettings'
import { unique } from '../records'
import { DecisionRequirements } from '../decision-gates'
import { OpenWorker, Checkout } from './AgentRows'
import { RecoveredReview, RecoveryOption } from './RecoveryOption'
import { CancellationReceipt, DependencyReview } from './DependencyReview'
import {
  HeldQuestions,
  holdsQuestion,
  liveStop,
  pausedMove,
  PausedMoveNotice,
  StopOutcome,
  StopReview,
} from './StopReview'
import { AttemptHistory } from '../TaskEvidence'
import { ResultReview } from './ResultReview'
import { by as byId, label as name } from '../model'
import type { Issue } from '../types'
import { usePanel, useProjectTag } from './context'
import { submit, Head, Block } from './Panel'
import { date } from './format'
import { TaskRow, resumeTarget } from './TaskRows'
import { useResumeOutcomes } from './MoveOutcomes'
import { ResumeSharing } from './ContinuationNote'
import { dismissalNotice, recordedOutcome } from '../work/decisionRecord'
import { DecisionImpact } from './DecisionImpact'
import { EffortIssue } from './EffortIssue'
import { Proposal } from './Proposal'
import { SharedDecisionPreview } from './SharedDecisionPreview'
import { developerQuestion } from '../peerLabels'
import { AssignmentIdentity } from './AssignmentIdentity'
import { PeerAnswerReceipt } from './PeerAnswerReceipt'
import { ReviewReceipt } from './ReviewReceipt'
import { PendingRevision } from './PendingRevision'
import { isRevision, RevisionRequest, ReviewHistory } from './ReviewHistory'
import { PermissionActions, PermissionDetails, PermissionOrigin } from './Permission'
import { answerIdentity, usePeerAnswerCheck, type LocalAnswer } from './usePeerAnswerCheck'
import { inboxAnswerScope, useInboxAnswerDraft } from './useInboxAnswerDraft'
import { ResolvedFeedback } from './ResolvedFeedback'
import { feedbackLifetime } from './reviewRecovery'
import { reviewContext, useReviewDraft } from './useReviewDraft'
import './issue-project.css'

export function IssueDetail({ i }: { i: Issue }) {
  const { p } = usePanel()
  const tag = useProjectTag()
  return (
    <>
      {tag && (
        <div className="rd-issue-project">
          <Folder size={14} aria-hidden />
          <bdi className="rd-ellipsis" title={p.name}>
            {p.name}
          </bdi>
          <bdi> · {tag}</bdi>
        </div>
      )}
      <IssueContent i={i} />
    </>
  )
}

function IssueContent({ i }: { i: Issue }) {
  const { p, foreground, snapshot } = usePanel()
  // The issue frame survives an incoming receipt, but the keyed feedback
  // editor does not. Never borrow a receipt from a covered or reopened frame.
  const [local, keepLocal] = useState<LocalAnswer>()
  const accepted = useRef<Issue | undefined>(undefined)
  useLayoutEffect(() => {
    accepted.current =
      foreground !== false &&
      i.kind === 'review' &&
      i.closed === 'Accept result' &&
      i.acceptance &&
      unique(p.issues, i.id) === i
        ? i
        : undefined
    return () => {
      accepted.current = undefined
    }
  }, [foreground, i, p])
  const scope = useMemo(() => inboxAnswerScope(p, i, snapshot?.projects), [p, i, snapshot?.projects])
  const peer = useMemo(() => peerQuestion(p, i), [p, i])
  if (i.closed && i.kind === 'question' && 'peerQuestion' in i && i.peerQuestion === true)
    return <PeerAnswerReceipt issue={i} local={local} />
  if (peer === null)
    return (
      <Head
        icon={<Inbox size={18} />}
        title="Question unavailable"
        detail="The question, agents or assignment could not be matched."
      />
    )
  // This hold is derived from the queue. It has no answer or resume action.
  if (i.kind === 'effort') return <EffortIssue issue={i} />
  // A replacement request can reuse the same panel. Never carry structured
  // answers, review feedback or acknowledgments across that boundary.
  const key =
    scope ||
    JSON.stringify([
      p.id,
      i.id,
      i.at,
      i.kind,
      !!i.closed,
      i.worker,
      i.task,
      i.turn,
      'request' in i ? i.request : null,
      i.answerVersion,
      peer?.message.id,
      peer?.specialist.id,
      peer?.task?.assignmentVersion,
      i.reviewChanges,
      i.kind === 'input' ? i.questions : undefined,
    ])
  return <IssueBody key={key} i={i} scope={scope} peer={peer} keepLocal={keepLocal} accepted={accepted} />
}

type IssueProps = {
  i: Issue
  scope: string
  keepLocal: (answer?: LocalAnswer) => void
  peer?: NonNullable<ReturnType<typeof peerQuestion>>
  accepted: React.RefObject<Issue | undefined>
}

function IssueBody({ i, scope, accepted, peer, keepLocal }: IssueProps) {
  const { p, run, open, close, busy, snapshot } = usePanel()
  const draft = useInboxAnswerDraft(scope, i)
  const check = usePeerAnswerCheck(peer)
  // A read can still show the question as open while the original POST
  // is in flight. Keep tracking edits in this keyed editor until it retires.
  const attempted = useRef(false)
  const key = peer && scope && answerIdentity(p.id, i, peer.message)
  useLayoutEffect(() => {
    if (draft.pending || check.guarding) attempted.current = true
    keepLocal(attempted.current && key && draft.text.trim() ? { key, text: draft.text } : undefined)
  }, [key, draft.text, draft.pending, check.guarding, keepLocal])
  const askerLabel = peer && developerQuestion(peer.message) ? 'You asked on behalf of' : 'Asked by'
  const account = peer && threadAccounts(p, turnAccounts(snapshot))
  const canReply = useMemo(() => {
    if (!scope || !peer || !inboxQuestions(p).has(peer.message)) return false
    // The linked reply posts a peer message. Both endpoints must support it.
    const accounts = turnAccounts(snapshot)
    return [peer.asker, peer.specialist].every((w) => turnAccount(w, accounts).profile?.provider === 'codex')
  }, [scope, peer, p, snapshot])
  const result = useRef<HTMLDivElement>(null)
  const [checkingOrActive, setCheckingOrActive] = useState(false)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const held = i.kind === 'exchange' ? new Set(i.deliveries) : null
  const questioning =
    held && new Set(p.messages.filter((m) => held.has(m.id) && m.kind === 'question').map((m) => m.task))
  const t = p.tasks.find((t) => t.id === i.task)
  const paused = pausedMove(p, t) === i
  const agent = byId(p, i.worker)
  const proposal = i.kind === 'review' && !!(i.proposalId || t?.planOnly || t?.proposal)
  const context = useMemo(
    () => (i.kind === 'review' && !proposal ? reviewContext(p, i, snapshot) : null),
    [i, p, proposal, snapshot],
  )
  const review = !i.closed && context
  const receipt = i.kind === 'review' && i.closed === 'Accept result' && !proposal
  const revision = isRevision(i)
  const permission = i.kind === 'permission',
    overlap = i.kind === 'overlap',
    input = i.kind === 'input',
    question = i.kind === 'question'
  const recovery = !i.closed && ['failed', 'interrupted', 'delivery'].includes(i.kind)
  const resume = useResumeOutcomes(recovery ? t : undefined, recovery && !i.task && i.message ? i : undefined)
  const waitHint = useId()
  const excluded =
    overlap &&
    i.other &&
    t?.worker === i.worker &&
    t.moveNote?.worker === i.worker &&
    Array.isArray(t.moveNote.omitResults) &&
    t.moveNote.omitResults.includes(i.other)
  const omitRequest =
    overlap &&
    !i.closed &&
    !excluded &&
    !p.activityStale &&
    !p.storageHold &&
    i.other &&
    t?.assignmentVersion &&
    canOmitOverlap(p, i, t)
      ? {
          id: i.id,
          answer: 'Wait without excerpt',
          expectedAssignmentVersion: t.assignmentVersion,
          expectedOther: i.other,
        }
      : undefined
  const closedDependency = i.kind === 'dependency' && !!i.closed
  const closedStop = i.kind === 'stop' && !!i.closed
  const stopping = !i.closed && 'request' in i && i.request != null && !!agent?.run?.stop
  const reviewing = review && !stopping
  const stop = stopping && p.issues.find((v) => v.worker === i.worker && v.task === i.task && liveStop(p, v))
  const onHold = i.stop || (t && !t.attempts?.at(-1)?.turn) ? setCheckingOrActive : undefined
  const outcome = recordedOutcome(i)
  const delivery = i.kind === 'delivery' && !i.closed ? unique(p.messages, i.message) : undefined
  const assigned =
    delivery && delivery.to === i.worker && delivery.failed ? boundHandoffTask(p, delivery) : undefined
  const dismissal =
    assigned?.status === 'cancelled'
      ? 'The assigned task was cancelled. Resume holds this handoff for a new assignment. Dismiss closes delivery without retrying.'
      : assigned
        ? 'Dismiss skips the delivery retry. The assigned task still has a saved copy of this handoff and may start when you resolve this request.'
        : dismissalNotice(p, i)
  const title = i.closed
    ? (outcome?.state ?? (closedDependency ? 'Prerequisite review' : 'Resolved'))
    : i.claudeHandoff
      ? 'Claude Code handoff'
      : check.confirmed
        ? 'Peer question'
        : permission
          ? 'Permission request'
          : overlap
            ? 'File conflict'
            : input || question
              ? 'Decision needed'
              : 'Review needed'
  function resolve(answer: string) {
    if (!check.begin()) return
    run(
      'resolve',
      {
        id: i.id,
        answer,
        ...(question && i.answerVersion && { expectedAnswerVersion: i.answerVersion }),
        ...(answer === 'Resume' && t && { ...resumeTarget(t), ...resume.fields }),
        ...(input && { answers }),
        reviewChanges: i.reviewChanges,
        deliveries: held ? i.deliveries : undefined,
      },
      close,
    ).then(check.settled)
  }
  const answerDisabled = busy || draft.pending || check.pending || (!input && !draft.text.trim())
  return (
    <>
      <Head
        icon={permission ? <ShieldQuestion size={19} /> : <Inbox size={18} />}
        title={closedStop ? 'Stop request closed' : receipt ? 'Review receipt' : title}
        actions={
          reviewing && (
            <button
              type="button"
              className="rd-link rd-result-jump"
              aria-label="Go to result evidence"
              onClick={() => {
                result.current?.focus({ preventScroll: true })
                result.current?.scrollIntoView({ block: 'start' })
              }}
            >
              Evidence <ArrowDown size={14} aria-hidden />
            </button>
          )
        }
        detail={
          receipt
            ? p.name + ' · Requested ' + date(i.at)
            : closedDependency
              ? p.name + ' · Opened ' + date(i.at)
              : [p.name, p.demo ? 'Demo' : agent?.branch || p.branch, date(i.at)].filter(Boolean).join(' · ')
        }
      />
      <div className="rd-body rd-issue">
        <div className="rd-inline rd-space">
          {peer ? (
            <div className="rd-stack rd-tight rd-fill" role="group" aria-label="Peer question">
              {[peer.asker, peer.specialist].map((w) => (
                <div key={w.id} className="rd-inline rd-wrap permission-agent">
                  {w === peer.asker ? askerLabel : 'Sent to'}
                  <OpenWorker id={w.id} />
                  {account && (
                    <span className="rd-muted">
                      Current account · <bdi>{account(w)}</bdi>
                    </span>
                  )}
                </div>
              ))}
              {peer.task && <AssignmentIdentity task={peer.task} />}
            </div>
          ) : permission || question ? (
            <div className="rd-inline rd-wrap rd-fill permission-agent">
              <OpenWorker id={i.worker} />
              {agent?.role && <span className="rd-muted">{agent.role}</span>}
            </div>
          ) : (
            <OpenWorker id={i.worker} />
          )}
          {!i.closed && !check.confirmed && (
            <span className="rd-pill" data-status="blocked">
              {stopping ? 'Stopping' : 'Needs you'}
            </span>
          )}
        </div>
        {permission && <PermissionOrigin issue={i} worker={agent} />}
        <h3 className="rd-title">{peer?.message.text ?? i.title}</h3>
        {peer && !check.guarding && <p className="rd-muted">No linked answer was recorded.</p>}
        {paused && (
          <>
            <PausedMoveNotice inbox />
            <DecisionImpact issue={i} task={t} />
          </>
        )}
        {i.closed && context?.copy && <ResolvedFeedback key={context.copy} scope={context.copy} />}
        {revision ? (
          <RevisionRequest issue={i} />
        ) : receipt ? (
          <ReviewReceipt issue={i} />
        ) : closedDependency ? (
          <CancellationReceipt issue={i} />
        ) : (
          <>
            {(i.kind === 'review' || (i.kind === 'stop' && !i.closed)) && agent && (
              <Checkout worker={agent} />
            )}
            {t && <AttemptHistory p={p} open={open} attempts={t.attempts} />}
          </>
        )}
        {!i.closed && !i.stop && t && t.worker === i.worker && ['failed', 'interrupted'].includes(i.kind) && (
          <PendingRevision task={t} />
        )}
        {recovery &&
          (t ? (
            <RecoveryOption task={t} onHold={onHold} />
          ) : (
            <RecoveryOption onHold={onHold} message={p.messages.find((m) => m.id === i.message)} />
          ))}
        {!peer &&
          !revision &&
          !closedStop &&
          !closedDependency &&
          (i.kind !== 'review' || i.closed || proposal) &&
          i.reason &&
          (!i.closed && i.stop ? (
            <details className="rd-output">
              <summary>
                Original request ·{' '}
                {i.stop.move
                  ? 'Reassign to ' + (byId(p, i.stop.move)?.name || 'another agent')
                  : i.stop.kind === 'cancel'
                    ? 'Cancel task'
                    : 'Interrupt'}
              </summary>
              <p className="rd-copy">{i.reason}</p>
            </details>
          ) : permission ? (
            <PermissionDetails text={i.reason} />
          ) : (
            <p className="rd-copy">{i.reason}</p>
          ))}
        {closedDependency
          ? t && (
              <div className="rd-stack rd-tight">
                <span className="rd-name">Current work</span>
                <AttemptHistory p={p} open={open} attempts={t.attempts} />
                <TaskRow task={t} person />
              </div>
            )
          : !reviewing && !paused && <DecisionImpact issue={i} task={t} />}
        {(i.deliveries ?? (i.message ? [i.message] : [])).map((id) => (
          <button key={id} className="rd-btn" onClick={() => open({ kind: 'message', id })}>
            Review message
            {i.deliveries?.length ? ' from ' + name(p, p.messages.find((m) => m.id === id)?.from) : ''}
            <ChevronRight size={14} />
          </button>
        ))}
        {assigned && unique(p.tasks, assigned.id) === assigned && (
          <div className="rd-stack rd-tight">
            <span className="rd-name">Assigned handoff</span>
            <TaskRow task={assigned} />
          </div>
        )}
        <HeldQuestions issue={i} />
        {i.recommendation && (
          <div className="rd-box rd-suggest">
            <span className="rd-name rd-inline">
              <Lightbulb size={16} />
              Recommendation
            </span>
            <p className="rd-copy">{i.recommendation}</p>
            {!i.closed && question && (
              <button
                className="rd-link"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => draft.edit(i.recommendation!)}
              >
                Use recommendation
                <ArrowRight size={14} />
              </button>
            )}
          </div>
        )}
        {proposal ? (
          t ? (
            <Proposal task={t} issue={i} />
          ) : (
            <p role="status">The planning task is unavailable.</p>
          )
        ) : closedStop ? (
          <StopOutcome issue={i} />
        ) : stopping ? (
          <div className="rd-stack rd-tight">
            <p role="status">This turn is stopping. Relay cannot send a response to this request.</p>
            {stop && (
              <button className="rd-btn" onClick={() => open({ kind: 'issue', id: stop.id })}>
                Review stop <ChevronRight size={14} />
              </button>
            )}
          </div>
        ) : i.closed ? (
          !revision &&
          !receipt &&
          !closedDependency && (
            <div
              className={
                outcome
                  ? outcome.state === 'Unconfirmed'
                    ? 'rd-box rd-callout'
                    : 'rd-box'
                  : 'rd-box rd-success'
              }
            >
              <Block label={outcome ? 'Recorded outcome' : 'Response'} text={outcome?.text ?? i.closed} />
              {i.kind === 'interrupted' && i.recoveredReview && <RecoveredReview issue={i} />}
            </div>
          )
        ) : i.kind === 'stop' ? (
          <StopReview issue={i} />
        ) : held ? (
          <div className="rd-stack" key={JSON.stringify(i.deliveries)}>
            {questioning && p.tasks.some((t) => questioning.has(t.id) && t.status === 'waiting') && (
              <>
                <p className="rd-copy">
                  Stopping this exchange interrupts work waiting for these answers. You can resume each
                  assignment separately.
                </p>
                {p.tasks
                  .filter((t) => questioning.has(t.id) && t.status === 'waiting')
                  .map((t) => (
                    <TaskRow key={t.id} task={t} person />
                  ))}
              </>
            )}
            <div className="rd-inline rd-wrap">
              <button className="rd-btn rd-fill" disabled={busy} onClick={() => resolve('Allow 6 more')}>
                Allow 6 more
              </button>
              <button className="rd-primary rd-fill" disabled={busy} onClick={() => resolve('Stop exchange')}>
                Stop exchange
              </button>
            </div>
          </div>
        ) : i.kind === 'review' ? (
          <div className="rd-stack rd-result-layout">
            <DecisionImpact issue={i} task={t} />
            <div
              className="rd-stack rd-result-main"
              ref={result}
              tabIndex={0}
              role="group"
              aria-label="Result evidence and feedback"
            >
              <ResultReview issue={i} />
              {t && !i.closed && <UpdateAddress task={t} />}
              {t && <ReviewHistory task={t} />}
              {!!i.reviewChanges?.length && t && (
                <DecisionRequirements p={p} task={t} open={open} busy={busy} />
              )}
              {review && (
                <ReviewFeedback
                  key={review.key}
                  i={i}
                  scope={review.scope}
                  copy={review.copy}
                  accepted={accepted}
                  recovered={review.recovered}
                />
              )}
            </div>
          </div>
        ) : i.kind === 'dependency' ? (
          <DependencyReview
            key={JSON.stringify([t?.assignmentVersion, i.cancelledPrerequisites])}
            issue={i}
            task={t}
          />
        ) : i.claudeHandoff && question ? (
          <div className="rd-box rd-stack">
            <strong>{agent?.name} is waiting for a report</strong>
            <span className="rd-muted">
              Review the brief above. Choose a subscription in Terminal and press Enter in Claude Code to send
              it. Only the answer you return goes back to this turn.
            </span>
            <button
              className="rd-primary"
              disabled={busy || !agent || !i.answerVersion || !p.cwd}
              onClick={() => {
                if (!agent || !i.answerVersion || !p.cwd) return
                open({
                  kind: 'terminal',
                  worker: agent.id,
                  terminalCheckout: { root: p.cwd, cwd: agent.cwd || p.cwd },
                  claudeHandoff: { issue: i.id, version: i.answerVersion, worker: agent.id },
                })
              }}
            >
              Review in Claude Code
            </button>
            <button
              className="rd-btn"
              disabled={busy || !i.answerVersion}
              onClick={() =>
                run(
                  'resolve',
                  { id: i.id, expectedAnswerVersion: i.answerVersion, claudeReply: 'skip', answer: 'Skip' },
                  close,
                )
              }
            >
              Continue without Claude
            </button>
          </div>
        ) : check.confirmed && !draft.text ? (
          <form>{check.control}</form>
        ) : question || input ? (
          <form
            className="rd-stack"
            onSubmit={submit(() => {
              if (check.control) return
              if (scope) void draft.send(check)
              else resolve(input ? Object.values(answers).join(' · ') : draft.text.trim())
            })}
          >
            {draft.outdated && <OutdatedAnswer text={draft.outdated} discard={draft.discardCopy} />}
            {input ? (
              i.questions?.map((q, n) => (
                <div className="rd-stack rd-tight" key={q.id}>
                  <label className="rd-field">
                    {n ? q.question : q.header || 'Your answer'}
                    <textarea
                      required
                      rows={2}
                      value={Object.hasOwn(answers, q.id) ? answers[q.id] : ''}
                      onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
                    />
                  </label>
                  {q.options?.map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      className="rd-row"
                      onClick={() => setAnswers({ ...answers, [q.id]: opt.label })}
                    >
                      <div className="rd-fill">
                        {opt.label}
                        <span className="rd-muted" style={{ display: 'block' }}>
                          {opt.description}
                        </span>
                      </div>
                      {answers[q.id] === opt.label && <Check size={15} />}
                    </button>
                  ))}
                </div>
              ))
            ) : (
              <label className="rd-field">
                Your decision
                <textarea
                  required
                  rows={2}
                  value={draft.text}
                  placeholder="Give direction or use the recommendation…"
                  onChange={(e) => draft.edit(e.target.value)}
                />
                <span className="rd-muted">
                  {peer ? (
                    <>
                      Replies to <bdi>{peer.from}</bdi> on behalf of <bdi>{peer.to}</bdi>
                    </>
                  ) : (
                    <>Sends to {name(p, i.worker)}</>
                  )}
                  {canReply
                    ? '. Both choices save a visible reply in the thread. Send answer also saves the decision in the brief.'
                    : ' and saves the decision in the brief.'}
                </span>
                {draft.oversized && (
                  <span role="status" className="rd-muted">
                    This answer is too long to keep when you leave the panel.
                  </span>
                )}
              </label>
            )}
            {check.progress}
            {peer && !check.guarding && !draft.pending && (
              <SharedDecisionPreview peer={peer} answer={draft.text} />
            )}
            {check.control || (
              <div className={canReply ? 'rd-inline rd-wrap' : 'rd-stack'}>
                <button type="submit" className="rd-primary" disabled={answerDisabled}>
                  <Send size={14} />
                  {peer ? 'Send answer' : 'Send and resume'}
                </button>
                {canReply && (
                  <button
                    type="button"
                    className="rd-btn"
                    disabled={answerDisabled}
                    onClick={() => void draft.send(check, 'reply')}
                  >
                    Reply only
                  </button>
                )}
              </div>
            )}
          </form>
        ) : permission ? (
          <PermissionActions issue={i} resolve={resolve} />
        ) : (
          <div className="rd-inline rd-wrap">
            {dismissal && (
              <p className="rd-muted" style={{ flexBasis: '100%' }}>
                {dismissal}
              </p>
            )}
            {overlap && (
              <p id={waitHint} className="rd-muted" style={{ flexBasis: '100%' }}>
                Waiting makes the other task a prerequisite.{' '}
                {excluded
                  ? 'Its result excerpt is already excluded for this attempt.'
                  : 'The next prompt may include an excerpt of its result.'}
                {omitRequest &&
                  ' “Wait without excerpt” still requires success and omits the excerpt for this attempt only.'}
              </p>
            )}
            {t?.subagentGrant?.lead ? (
              <span className="rd-muted">Start a new task to approve another model team.</span>
            ) : (
              resume.panel
            )}
            {!overlap && t && !t.subagentGrant?.lead && t.worker === i.worker && <ResumeSharing task={t} />}
            {i.stop && !checkingOrActive && (
              <p className="rd-muted" style={{ flexBasis: '100%' }}>
                Dismiss and Resume can both start queued work for {name(p, i.worker)}.
                {!i.stop.active && ' Verify the turn has stopped first.'}
                {p.messages.some((m) => holdsQuestion(p, i, m)) &&
                  ' Resume releases held questions. Dismiss retires them.'}
              </p>
            )}
            <button
              className="rd-btn rd-fill"
              disabled={busy || checkingOrActive}
              onClick={() => resolve(overlap ? 'Proceed' : 'Dismiss')}
            >
              {overlap ? 'Proceed anyway' : 'Dismiss'}
            </button>
            {!t?.subagentGrant?.lead && (
              <button
                className={paused ? 'rd-btn rd-fill' : 'rd-primary rd-fill'}
                disabled={busy || checkingOrActive || resume.blocked}
                aria-describedby={overlap ? waitHint : undefined}
                onClick={() => resolve(overlap ? 'Wait' : 'Resume')}
              >
                {overlap ? 'Wait for task' : paused ? 'Resume with original agent' : 'Resume'}
              </button>
            )}
            {/* A new assignment or conflict must not inherit keyboard focus from the old action. */}
            {omitRequest && (
              <button
                key={JSON.stringify(omitRequest)}
                type="button"
                className="rd-btn"
                style={{ flexBasis: '100%' }}
                disabled={busy || checkingOrActive}
                aria-describedby={waitHint}
                onClick={() => run('resolve', omitRequest, close)}
              >
                Wait without excerpt
              </button>
            )}
          </div>
        )}
      </div>
    </>
  )
}

// Reset just this editor on replacement. Keep the linked evidence and
// decision warnings mounted so they can explain what changed.
function ReviewFeedback({
  i,
  scope,
  copy,
  accepted,
  recovered,
}: Pick<IssueProps, 'i' | 'scope' | 'accepted'> & { recovered: boolean; copy: string }) {
  const { p, busy } = usePanel()
  const feedback = useReviewDraft(scope, copy, i, accepted)
  const editor = useRef<HTMLTextAreaElement>(null)
  const { status, options, problem, retry, resume } = feedback.recovery
  const team = p.tasks.some((t) => t.id === i.task && t.subagentGrant?.lead)
  const textOnly = team || p.workers.some((w) => w.id === i.worker && w.provider === 'claude')
  const hint = useId()
  const [reviewedReply, setReviewedReply] = useState<string>()
  const [acknowledged, setAcknowledged] = useState('')
  const changed = i.reviewChanges?.length ? JSON.stringify(i.reviewChanges) : ''
  return (
    <>
      {changed && p.tasks.some((t) => t.id === i.task) && (
        <label className="rd-check">
          <input
            type="checkbox"
            checked={acknowledged === changed}
            onChange={(e) => setAcknowledged(e.target.checked ? changed : '')}
          />
          <span>I reviewed the changed decisions. This result still applies.</span>
        </label>
      )}
      {recovered && (
        <label className="rd-check">
          <input
            type="checkbox"
            checked={!!i.result && reviewedReply === i.result}
            onChange={(e) => setReviewedReply(e.target.checked ? i.result : undefined)}
          />
          <span>I checked the recovered reply against the current checkout.</span>
        </label>
      )}
      {textOnly ? (
        <span className="rd-muted">
          {team
            ? 'Start a new task to approve another model team.'
            : 'Claude supports acceptance only. Start a new assignment for follow-up work.'}
        </span>
      ) : (
        <label className="rd-field">
          Request changes
          <textarea
            rows={2}
            ref={editor}
            placeholder="What should the agent revise?"
            autoComplete="off"
            spellCheck={false}
            readOnly={feedback.readOnly}
            aria-describedby={feedback.readOnly || feedback.text ? hint : undefined}
            value={feedback.text}
            onChange={(e) => feedback.edit(e.target.value)}
          />
        </label>
      )}
      {feedback.readOnly && !textOnly && (
        <span id={hint} className="rd-muted" role="status">
          Waiting for confirmation. Feedback is read-only.
        </span>
      )}
      {!feedback.readOnly && feedback.text && !textOnly && (
        <span id={hint} className="rd-muted">
          {feedback.localOnly
            ? 'This feedback stays in the open panel only.'
            : status === 'saved'
              ? 'Feedback saved on this device for up to 30 minutes.'
              : status === 'saving'
                ? 'Saving feedback…'
                : 'Feedback is only in this tab.'}
        </span>
      )}
      {!textOnly && !feedback.sending && feedback.recovery.leave && (
        <button
          type="button"
          className="rd-link"
          onClick={() => {
            feedback.chooseAnother()
            editor.current?.focus()
          }}
        >
          Choose another draft
        </button>
      )}
      {!textOnly && (problem || status === 'failed' || status === 'uncleared') && (
        <div className="rd-inline rd-wrap" role="alert">
          {problem ||
            (status === 'uncleared'
              ? 'Could not remove saved feedback.'
              : 'Could not save feedback on this device.')}
          <button type="button" className="rd-btn rd-mini" onClick={retry}>
            Retry
          </button>
        </div>
      )}
      {!textOnly &&
        !feedback.text &&
        !feedback.sending &&
        options.map((copy, index) => (
          <button
            type="button"
            className="rd-btn"
            key={copy.key}
            aria-label="Restore feedback"
            aria-description={
              options.length > 1
                ? `Draft ${index + 1} of ${options.length}, saved ${new Date(copy.expires - feedbackLifetime).toLocaleTimeString()}`
                : undefined
            }
            onClick={async () => {
              if (await resume(copy)) editor.current?.focus()
            }}
          >
            Restore feedback
            {options.length > 1 &&
              ' · ' + (index + 1) + ' · ' + new Date(copy.expires - feedbackLifetime).toLocaleTimeString()}
          </button>
        ))}
      <div className="rd-inline">
        {!textOnly && (
          <button
            className="rd-btn rd-fill"
            disabled={busy || feedback.sending || feedback.checking || !feedback.text.trim()}
            onKeyDown={(e) => {
              if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault()
            }}
            onClick={() => feedback.submit('revise')}
          >
            Send back
          </button>
        )}
        <button
          className="rd-primary rd-fill"
          disabled={
            busy ||
            feedback.sending ||
            feedback.checkRequired ||
            (!!changed && acknowledged !== changed) ||
            (recovered && (!i.result || reviewedReply !== i.result))
          }
          onKeyDown={(e) => {
            if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault()
          }}
          onClick={() => feedback.submit('accept')}
        >
          Accept result
        </button>
      </div>
    </>
  )
}

function OutdatedAnswer({ text, discard }: { text: string; discard: () => void }) {
  const [notice, setNotice] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setNotice('Copied')
    } catch {
      setNotice('Select the text to copy it manually.')
    }
  }
  return (
    <details className="rd-box rd-deps">
      <summary>
        Review outdated draft <ChevronRight size={14} />
      </summary>
      <div className="rd-stack rd-tight">
        <p className="rd-muted">
          The request changed. Review this text before reusing it. This copy expires within five minutes.
        </p>
        <p className="rd-copy" tabIndex={0} style={{ maxHeight: 140, overflow: 'auto', userSelect: 'text' }}>
          {text}
        </p>
        <div className="rd-inline rd-wrap">
          <button type="button" className="rd-btn rd-mini" onClick={copy}>
            Copy draft
          </button>
          <button type="button" className="rd-link" onClick={discard}>
            Discard draft
          </button>
          <span role="status" className="rd-muted">
            {notice}
          </span>
        </div>
      </div>
    </details>
  )
}
