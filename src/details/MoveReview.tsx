import type { RefObject } from 'react'
import { ArrowRightLeft, History } from 'lucide-react'
import { revisionFeedback } from '../../server/revision-input.mjs'
import { unique } from '../records'
import type { Project, Snapshot, Task, Worker } from '../types'
import { usePanel } from './context'
import './move-review.css'

function endpoint(p: Project, snapshot: Snapshot | undefined, worker: Worker) {
  const id = worker.accountId ?? 'default'
  const accounts = snapshot?.accounts ?? []
  const selected = unique(accounts, id)
  // A missing profile must never inherit another connection's name or status.
  const single = id === 'default' && !accounts.length
  const connection = single ? snapshot : selected
  const name = single ? 'Default' : selected?.name
  const ambiguous = name && accounts.some((a) => a.id !== id && a.name === name)
  const duplicate = p.workers.some(
    (w) => w.id !== worker.id && w.name.toLowerCase() === worker.name.toLowerCase(),
  )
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
    agent: worker.name + (duplicate ? ' (' + worker.id + ')' : ''),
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

function movingFields(task: Task) {
  const decisions = task.decisionRefs?.length || 0
  return [
    'Goal',
    task.context && 'context',
    task.expected && 'expected result',
    task.files && 'file scope',
    task.evidence && 'attached reference',
    revisionFeedback(task) && 'revision feedback',
    !!task.deps.length && 'prerequisites and their results',
    decisions &&
      decisions +
        ' required decision' +
        (decisions === 1 ? '' : 's') +
        ' at the pinned version' +
        (decisions === 1 ? '' : 's'),
  ]
    .filter(Boolean)
    .join(', ')
}

type Props = { task: Task; from: Worker; to: Worker; history: RefObject<HTMLDivElement | null> }

export function MoveReview({ task, from, to, history }: Props) {
  const { p, snapshot } = usePanel()
  const crossAccount = (from.accountId ?? 'default') !== (to.accountId ?? 'default')
  const shared = (from.cwd || p.cwd) === (to.cwd || p.cwd)
  if (p.demo || (!crossAccount && shared)) return null

  const source = endpoint(p, snapshot, from)
  const destination = endpoint(p, snapshot, to)
  const closes =
    p.issues.some((i) => i.task === task.id && !i.closed) ||
    p.messages.some((m) => m.task === task.id && m.kind === 'question' && m.state !== 'acted' && !m.dismissed)
  function reviewHistory() {
    const details = history.current?.querySelector('details')
    if (!details) return
    details.open = true
    const summary = details.querySelector('summary')
    summary?.focus({ preventScroll: true })
    summary?.scrollIntoView({ block: 'center' })
  }
  return (
    <section className="rd-move-review" aria-label="Reassignment review" aria-live="polite">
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
      <p>
        <strong>Moves with the task</strong> · {movingFields(task)}.
      </p>
      <p className="rd-muted">
        The new agent uses the shared project brief and its own instructions. Private conversation and prior
        permissions stay with the original thread.
      </p>
      {closes && <p>Reassignment closes open task requests and dismisses outstanding task questions.</p>}
      {task.requireCheck && <p>Check required again in the destination checkout.</p>}
      <p className={destination.status || to.queuePaused ? 'rd-warn' : 'rd-muted'}>
        {destination.status
          ? 'The task queues until this account is available.'
          : to.queuePaused || p.paused
            ? 'The task waits for the queue to resume.'
            : 'The task queues and can start a new turn as soon as it’s ready.'}
      </p>
      {!!task.attempts?.length && (
        <button type="button" className="rd-link" onClick={reviewHistory}>
          <History size={14} aria-hidden /> Review run history
        </button>
      )}
    </section>
  )
}
