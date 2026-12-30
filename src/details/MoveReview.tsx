import { noCheckout } from '../../server/agent-modules.mjs'
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { ArrowRightLeft, History } from 'lucide-react'
import { revisionFeedback } from '../../server/revision-input.mjs'
import { agentName, moveEndpoint } from './moveEndpoint'
import type { Task, Worker } from '../types'
import type { SavedDraft } from '../useTaskDraft'
import { usePanel } from './context'
import { unique, uniqueById } from '../records'
import { MoveContents } from './MoveContents'
import { MoveDeferred, type QueueChoice } from './MoveDeferred'
import { MoveReplies, useMoveReplies } from './MoveReplies'
import { MoveReports, type ReportPicker } from './MoveReports'
import { MoveCheckout, type CommitPicker } from './MoveCheckout'
import './move-review.css'

function Side({ label, value }: { label: string; value: ReturnType<typeof moveEndpoint> }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <strong>
          <bdi>{value.agent}</bdi>
        </strong>{' '}
        · <bdi>{value.account}</bdi>
        {value.status && <span className="rd-warn"> · {value.status}</span>}
        <div className="rd-muted" dir="ltr">
          <bdi>{value.branch}</bdi>
          {value.cwd && (
            <>
              {' '}
              · <code>{value.cwd}</code>
            </>
          )}
        </div>
      </dd>
    </div>
  )
}

// Both owner-change paths retire unresolved questions, even within a single checkout.
// An answer already on its way has a separate confirmation in ReplyDismissal.
function MoveQuestions({ task }: { task: Task }) {
  const { p, snapshot, open } = usePanel()
  const requests = p.issues.some((i) => i.task === task.id && !i.closed)
  const questions = p.messages.filter(
    (m) => m.task === task.id && m.kind === 'question' && m.state !== 'acted' && !m.dismissed,
  )
  if (!requests && !questions.length) return null
  const inspect =
    questions.length > 0 &&
    !p.activityStale &&
    !p.storageHold &&
    snapshot &&
    unique(snapshot.projects, p.id) === p &&
    unique(p.tasks, task.id) === task &&
    unique(p.workers, task.worker)
  const messages = inspect && new Set(uniqueById(p.messages))
  return (
    <div className="rd-stack rd-tight" role="status">
      {!!questions.length && (
        <p className="rd-warn">
          Moving this task dismisses {questions.length} unanswered{' '}
          {questions.length === 1 ? 'question' : 'questions'}.
        </p>
      )}
      {requests && <p className="rd-warn">Moving this task closes open task requests.</p>}
      {questions.map((m) => {
        const peer =
          messages &&
          messages.has(m) &&
          m.from === task.worker &&
          m.to !== task.worker &&
          unique(p.workers, m.to)
        if (!peer || m.replyTo) return null
        return (
          <button
            key={JSON.stringify([p.id, task.id, m.id, m.from, m.to, m.at])}
            className="rd-link"
            type="button"
            onClick={() => open({ kind: 'message', id: m.id, returnToMove: true })}
          >
            Open question for <bdi>{agentName(p, peer)}</bdi>
          </button>
        )
      })}
    </div>
  )
}

function movingFields(task: Task, draft?: SavedDraft, results?: ReportPicker, feedback?: string) {
  const { decisionRefs = [], evidence, deps } = draft ?? task
  const { context, expected, files } = draft?.content ?? task
  return [
    'Goal',
    (context?.trim() || draft?.delegate) && 'context',
    expected?.trim() && 'expected result',
    files?.trim() && 'file scope',
    evidence && 'attached reference',
    feedback && 'revision feedback',
    !!deps.length &&
      (results?.omitted.length
        ? 'prerequisites (see result sharing below)'
        : 'prerequisites and their results'),
    decisionRefs.length === 1
      ? '1 required decision (v' + decisionRefs[0].revision + ')'
      : decisionRefs.length && decisionRefs.length + ' required decisions at their pinned versions',
  ]
    .filter(Boolean)
    .join(', ')
}

export function moveDestination(worker?: Worker) {
  return worker ? { id: worker.id, missionVersion: worker.missionVersion } : null
}
export type Destination = ReturnType<typeof moveDestination>
export function currentDestination(pin: Destination, worker?: Worker) {
  return !!pin && pin.id === worker?.id && pin.missionVersion === worker.missionVersion
}

type Props = {
  task: Task
  from: Worker
  to: Worker
  pendingReplies?: ReactNode
  sharedBrief: ReactNode
  picker?: CommitPicker
} & (
  | {
      history: RefObject<HTMLDivElement | null>
      draft?: never
      results?: ReportPicker
      queueChoice?: QueueChoice
    }
  | { draft: SavedDraft; history?: never; results?: never; queueChoice?: never }
)

export function MoveReview({
  task,
  from,
  to,
  pendingReplies,
  sharedBrief,
  history,
  draft,
  picker,
  results,
  queueChoice,
}: Props) {
  const { p, snapshot } = usePanel()
  const review = useRef<HTMLElement>(null)
  const replies = useMoveReplies(task, draft ? to : undefined)
  const pending = !!draft && !!task.moveNote
  useLayoutEffect(() => {
    // In Edit the pending note warning sits between the selector and this card.
    if (!pending) review.current?.scrollIntoView({ block: 'nearest' })
  }, [to.id, pending])
  const crossAccount = (from.accountId ?? 'default') !== (to.accountId ?? 'default')
  const resultOnly = noCheckout(from) || noCheckout(to)
  const shared = !resultOnly && (from.cwd || p.cwd) === (to.cwd || p.cwd)
  if (p.demo) return null
  const feedback = draft
    ? draft.revision?.goalOnly
      ? undefined
      : draft.revision?.text.trim()
    : revisionFeedback(task)
  const deps = (draft ?? task).deps ?? []
  const previews = (
    <>
      <MoveContents task={task} draft={draft} feedback={feedback} />
      <MoveQuestions task={task} />
      {pendingReplies}
      {draft && <MoveReplies replies={replies} to={to} />}
      {sharedBrief}
      <MoveDeferred
        choice={queueChoice}
        key={JSON.stringify([p.id, task.id, from.id, to.id])}
        task={task}
        to={to}
        name={agentName(p, to)}
      />
      {!!deps.length && <MoveReports key={to.id} task={task} deps={deps} picker={results} />}
    </>
  )
  const destination = moveEndpoint(p, snapshot, to)
  if (!crossAccount && shared && !from.threadAccountMismatch)
    return (
      <>
        {(destination.agent !== to.name ||
          destination.status ||
          to.queuePaused ||
          !!p.accountRecommendations?.order.length ||
          (snapshot?.accounts?.length ?? 0) > 1) && (
          <p className={destination.status || to.queuePaused ? 'rd-warn' : 'rd-muted'} role="status">
            <bdi>{destination.agent}</bdi> · <bdi>{destination.account}</bdi> · Shared checkout
            {destination.status && ' · ' + destination.status}
            {to.queuePaused && ' · Agent queue paused'}
          </p>
        )}
        {previews}
      </>
    )

  const source = moveEndpoint(p, snapshot, from)
  const needsResume = draft && (task.status === 'failed' || task.status === 'interrupted')
  function reviewHistory() {
    const details = history?.current?.querySelector('details')
    if (!details) return
    details.open = true
    const summary = details.querySelector('summary')
    summary?.focus({ preventScroll: true })
    summary?.scrollIntoView({ block: 'center' })
  }
  return (
    <section
      ref={review}
      className="rd-move-review"
      aria-label="Reassignment review"
      aria-live="polite"
      style={{ scrollMarginBlock: '160px 84px' }}
    >
      <h4 className="rd-inline">
        <ArrowRightLeft size={14} aria-hidden />
        {crossAccount && 'Different accounts · '}
        {resultOnly ? 'No shared checkout' : shared ? 'Shared checkout' : 'Different checkouts'}
      </h4>
      <dl>
        <Side label="From" value={source} />
        <Side label="To" value={destination} />
      </dl>
      <p>
        {resultOnly
          ? 'Include any source material the next agent needs in the task context.'
          : shared
            ? 'Existing edits stay in place. Both agents can see uncommitted changes.'
            : 'Existing edits stay in the original checkout. Relay won’t copy or merge files.'}
      </p>
      {!shared && !resultOnly && <MoveCheckout task={task} from={from} to={to} picker={picker} />}
      <p>
        <strong>Moves with the task</strong> · {movingFields(task, draft, results, feedback)}.
      </p>
      {previews}
      <p className="rd-muted">
        The new agent uses the shared project brief and its own instructions. Private conversation and prior
        permissions stay with the original thread.
      </p>
      {(draft ?? task).requireCheck && <p>Check required again in the destination checkout.</p>}
      <p className={destination.status || to.queuePaused ? 'rd-warn' : 'rd-muted'}>
        {picker?.choice
          ? 'The task will wait for commit verification before starting.'
          : needsResume
            ? 'Saving won’t restart this task. Choose Resume when you’re ready.'
            : destination.status
              ? 'The task queues until this account is available.'
              : to.queuePaused || p.paused
                ? 'The task waits for the queue to resume.'
                : 'The task queues and can start a new turn as soon as it’s ready.'}
      </p>
      {history && !!task.attempts?.length && (
        <button type="button" className="rd-link" onClick={reviewHistory}>
          <History size={14} aria-hidden /> Review run history
        </button>
      )}
    </section>
  )
}
