import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { ArrowRightLeft, History } from 'lucide-react'
import { revisionFeedback } from '../../server/revision-input.mjs'
import { unique } from '../records'
import type { Project, Snapshot, Task, Worker } from '../types'
import type { SavedDraft } from '../useTaskDraft'
import { usePanel } from './context'
import { MoveContents } from './MoveContents'
import { MoveDeferred, type QueueChoice } from './MoveDeferred'
import { MoveReports, type ReportPicker } from './MoveReports'
import { MoveCheckout, type CommitPicker } from './MoveCheckout'
import './move-review.css'

function agentName(p: Project, worker: Worker) {
  const duplicate = p.workers.some(
    (w) => w.id !== worker.id && w.name.toLowerCase() === worker.name.toLowerCase(),
  )
  return duplicate ? worker.name + ' (' + worker.id + ')' : worker.name
}

function endpoint(p: Project, snapshot: Snapshot | undefined, worker: Worker) {
  const id = worker.accountId ?? 'default'
  const accounts = snapshot?.accounts ?? []
  const selected = unique(accounts, id)
  // A missing profile must never inherit another connection's name or status.
  const single = id === 'default' && !accounts.length
  const connection = single ? snapshot : selected
  const name = single ? 'Default' : selected?.name
  const ambiguous = name && accounts.some((a) => a.id !== id && a.name === name)
  const status = !name
    ? 'Account unavailable'
    : p.activityStale || !connection
      ? 'Status unknown'
      : !connection.online
        ? 'Offline'
        : connection.signedIn === false
          ? 'Signed out'
          : !connection.signedIn
            ? 'Checking sign-in'
            : undefined
  return {
    agent: agentName(p, worker),
    account: name ? name + (ambiguous ? ' (' + id + ')' : '') : id,
    status,
    branch: (worker.cwd ? worker.branch : p.branch) || 'Branch unknown',
    cwd: worker.cwd || p.cwd,
  }
}

function Side({ label, value }: { label: string; value: ReturnType<typeof endpoint> }) {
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

function movingFields(task: Task, draft?: SavedDraft, results?: ReportPicker) {
  const { decisionRefs = [], evidence, deps } = draft ?? task
  const { context, expected, files } = draft?.content ?? task
  const feedback = draft ? !draft.revision?.goalOnly && draft.revision?.text.trim() : revisionFeedback(task)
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

type Props = { task: Task; from: Worker; to: Worker; sharedBrief: ReactNode; picker?: CommitPicker } & (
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
  sharedBrief,
  history,
  draft,
  picker,
  results,
  queueChoice,
}: Props) {
  const { p, snapshot } = usePanel()
  const review = useRef<HTMLElement>(null)
  const pending = !!draft && !!task.moveNote
  useLayoutEffect(() => {
    // In Edit the pending note warning sits between the selector and this card.
    if (!pending) review.current?.scrollIntoView({ block: 'nearest' })
  }, [to.id, pending])
  const crossAccount = (from.accountId ?? 'default') !== (to.accountId ?? 'default')
  const shared = (from.cwd || p.cwd) === (to.cwd || p.cwd)
  if (p.demo) return null
  const previews = (
    <>
      {sharedBrief}
      <MoveDeferred
        choice={queueChoice}
        key={JSON.stringify([p.id, task.id, from.id, to.id])}
        task={task}
        to={to}
        name={agentName(p, to)}
      />
    </>
  )
  const deps = (draft ?? task).deps ?? []
  const reports = deps.length ? <MoveReports key={to.id} task={task} deps={deps} picker={results} /> : null
  if (!crossAccount && shared)
    return (
      <>
        {previews}
        {(task.status === 'failed' || task.status === 'interrupted') && reports}
      </>
    )

  const source = endpoint(p, snapshot, from)
  const destination = endpoint(p, snapshot, to)
  const needsResume = draft && (task.status === 'failed' || task.status === 'interrupted')
  const closes =
    p.issues.some((i) => i.task === task.id && !i.closed) ||
    p.messages.some((m) => m.task === task.id && m.kind === 'question' && m.state !== 'acted' && !m.dismissed)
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
        {shared ? 'Shared checkout' : 'Different checkouts'}
      </h4>
      <dl>
        <Side label="From" value={source} />
        <Side label="To" value={destination} />
      </dl>
      <p>
        {shared
          ? 'Existing edits stay in place. Both agents can see uncommitted changes.'
          : 'Existing edits stay in the original checkout. Relay won’t copy or merge files.'}
      </p>
      {!shared && <MoveCheckout task={task} from={from} to={to} picker={picker} />}
      <p>
        <strong>Moves with the task</strong> · {movingFields(task, draft, results)}.
      </p>
      <MoveContents task={task} draft={draft} />
      {previews}
      {reports}
      <p className="rd-muted">
        The new agent uses the shared project brief and its own instructions. Private conversation and prior
        permissions stay with the original thread.
      </p>
      {closes && <p>Reassignment closes open task requests and dismisses outstanding task questions.</p>}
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
