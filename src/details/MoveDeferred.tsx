import { useId, useMemo, useState } from 'react'
import { previewDeferred } from '../../server/deferred-context.mjs'
import {
  deferredQueue,
  matchesDeferredChoice,
  selectDeferred,
  validDeferredSelection,
} from '../../server/deferred-messages.mjs'
import { timestamp } from '../../server/attempt-evidence.mjs'
import { deliveryLabel, priorReceipt } from '../messageDelivery'
import { pendingResultFilter } from '../pendingMessages'
import { unique } from '../records'
import type { Message, Project, Task, Worker } from '../types'
import { usePanel } from './context'
import { date, kinds } from './format'
import './move-deferred.css'

export type QueueFilter = 'skip' | string[]
export type QueueChoice = {
  rows: ReturnType<typeof previewDeferred>
  filter?: QueueFilter
  disabled: boolean
  stale: boolean
  change: (filter?: QueueFilter) => void
}

// Match IDs in delivery order. Arrivals may join the preview without joining
// the selection. Missing or reordered items require another explicit choice.
export function reviewQueue(
  p: Project,
  task: Task,
  to: Worker,
  filter: QueueFilter | undefined,
  disabled: boolean,
  change: QueueChoice['change'],
): QueueChoice {
  const rows = previewDeferred(p, to.id, task)
  const ids = Array.isArray(filter) ? filter : undefined
  const current = ids && rows?.filter((row) => ids.includes(row.id))
  const stale = ids
    ? current?.length !== ids.length || current.some((row, i) => row.id !== ids[i])
    : filter === 'skip' && !rows
  return { rows, filter, stale, disabled, change }
}
type Props = { task: Task; to: Worker; name: string; choice?: QueueChoice }
type Entry = Pick<Message, 'id' | 'kind' | 'text' | 'files' | 'remaining'> & {
  from: string
  separateCheckout?: string
}

// The projection supplies all displayed message content. Look up only the
// matching delivery metadata, never the thread, result or original note.
function Receipt({ id, recipient, number }: { id: string; recipient: string; number: number }) {
  const { p } = usePanel()
  const m = unique(p.messages, id)
  if (!m || m.to !== recipient) return <span className="rd-muted">Receipt unavailable.</span>
  const prior = priorReceipt(m)
  return (
    <details>
      <summary aria-label={'Inspect receipt for message ' + number}>Inspect receipt</summary>
      <div className="rd-muted">
        <p>{deliveryLabel(m)} · Delivery unconfirmed</p>
        {timestamp(m.at) && <p>Queued {date(m.at)}</p>}
        {prior && <p>Prior receipt {date(prior)}</p>}
        {m.from && (
          <p>
            {m.createdByUser ? 'Sent by you for' : 'Sender'} · <bdi>{m.from}</bdi>
          </p>
        )}
        <p>
          Recipient · <bdi>{recipient}</bdi>
        </p>
        <p>
          Message ID · <bdi>{id}</bdi>
        </p>
      </div>
    </details>
  )
}

function Queue({
  rows,
  name,
  to,
  choice,
  taskPreview,
}: Pick<Props, 'name' | 'to' | 'choice'> & { rows: readonly Entry[]; taskPreview?: boolean }) {
  const selected = Array.isArray(choice?.filter) ? choice.filter : undefined
  const ids = rows.map((row) => row.id)
  const [expanded, setExpanded] = useState(false)
  return (
    <details className="rd-move-deferred" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>
        Queued messages for <bdi>{name}</bdi> ({rows.length})
      </summary>
      {expanded && choice && (
        <button
          key={JSON.stringify(ids)}
          className="rd-link"
          type="button"
          disabled={choice.disabled}
          onClick={() => choice.change(ids)}
        >
          {selected ? 'Select all shown' : 'Limit to messages shown'}
        </button>
      )}
      {expanded && (
        <section
          className="rd-stack rd-tight"
          aria-label={'Queued messages for ' + name}
          aria-live="off"
          tabIndex={0}
        >
          <p className="rd-muted">
            {taskPreview
              ? 'Untrusted references in delivery order. The queue can change before this task starts.'
              : 'By default, the next task to start or resume gets these messages as untrusted references. The queue can change.'}
          </p>
          {rows.map(({ id, kind, from, text, files, remaining, separateCheckout }, index) => (
            <article key={id} className="rd-stack rd-tight">
              <label className="rd-check">
                {selected && choice && (
                  <input
                    type="checkbox"
                    aria-label={'Include message ' + (index + 1) + ' from ' + from}
                    checked={selected.includes(id)}
                    disabled={choice.disabled || choice.stale}
                    onChange={(e) =>
                      choice.change(
                        ids.filter((key) => (key === id ? e.target.checked : selected.includes(key))),
                      )
                    }
                  />
                )}
                <strong>
                  {index + 1}. {kinds[kind] || kind} from <bdi>{from}</bdi>
                </strong>
              </label>
              {separateCheckout && (
                <p className="rd-muted">
                  Separate checkout · <bdi>{separateCheckout}</bdi>. Changes may be missing here.
                </p>
              )}
              <p className="rd-copy" dir="auto">
                {text}
              </p>
              {files && (
                <div>
                  <strong>Relevant files</strong>
                  <p className="rd-copy" dir="auto">
                    {files}
                  </p>
                </div>
              )}
              {remaining && (
                <div>
                  <strong>Remaining work</strong>
                  <p className="rd-copy" dir="auto">
                    {remaining}
                  </p>
                </div>
              )}
              <Receipt id={id} recipient={to.id} number={index + 1} />
            </article>
          ))}
        </section>
      )}
    </details>
  )
}

// Unlike a move review, a saved task must never render the excluded rows,
// even inside a collapsed preview. Match the dispatch and reservation checks.
export function TaskDeferred({ task, to }: Pick<Props, 'task' | 'to'>) {
  const { p } = usePanel()
  const result = task.resultFilter !== undefined
  const note = result ? pendingResultFilter(p, task) : task.moveNote
  const invalid = (
    <p className="rd-warn">
      Queued message selection unverified. Check the {result ? 'result handoff' : 'reassignment options'}.
    </p>
  )
  if (result && note?.worker !== to.id) return invalid
  const rows = previewDeferred(p, to.id, task)
  if (!rows) return <p className="rd-warn">Queued messages unverified. Wait for a fresh project snapshot.</p>

  // A peer answer can resume its own assignment outside the ordinary task
  // path. Resume also retries failed answers and unfinished questions.
  const peerPending = p.messages.some(
    (m) =>
      !m.dismissed &&
      ((m.resume === task.id && m.to === to.id && m.state === 'sent') ||
        (m.kind === 'question' && m.from === to.id && m.task === task.id && m.state !== 'acted')),
  )
  if (peerPending)
    return <p className="rd-muted">Queued messages not previewed while a peer reply is pending.</p>

  const selected = note?.onlyDeferred
  if (selected !== undefined && !validDeferredSelection(selected)) return invalid
  const { deferred, skippedDeferred } = selectDeferred(rows, note)
  const ids = deferred.map((row: Entry) => row.id)
  if (!matchesDeferredChoice(note, skippedDeferred, ids)) return invalid
  if (note?.skipDeferred)
    return <p className="rd-muted">This attempt skips queued messages, including later arrivals.</p>
  if (!deferred.length)
    return (
      <p className="rd-muted">
        {selected
          ? 'None of the selected queued messages are currently eligible.'
          : 'No queued messages are currently eligible.'}
      </p>
    )

  return (
    <>
      {selected && (
        <p className="rd-muted">
          Eligible now · {deferred.length} of {selected.length} selected. Later arrivals are excluded from
          this attempt.
        </p>
      )}
      <Queue rows={deferred} to={to} name={to.name} taskPreview />
    </>
  )
}

export function MoveDeferred({ task, to, name, choice }: Props) {
  const { p } = usePanel()
  const hint = useId()
  const rows = useMemo(
    () => (choice ? choice.rows : previewDeferred(p, to.id, task)),
    [choice, p, to.id, task],
  )
  const selected = Array.isArray(choice?.filter) ? choice.filter : undefined
  const empty = choice && rows?.length === 0 && !deferredQueue(p, to.id).held.length
  return (
    <>
      {!rows ? (
        <p className="rd-warn" role="status">
          Queued messages unverified. Wait for a fresh project snapshot.
        </p>
      ) : rows.length ? (
        <Queue rows={rows} to={to} name={name} choice={choice} />
      ) : null}
      {selected && choice && (
        <div className="rd-move-selection">
          {choice.stale ? (
            <p role="alert" className="rd-warn">
              Message selection unavailable. Review the queue and choose again.
            </p>
          ) : !selected.length ? (
            <p role="alert" className="rd-warn">
              Select at least one message or change delivery below.
            </p>
          ) : (
            <p role="status">
              Only {selected.length} selected · Only these messages can attach on this attempt. Later arrivals
              stay queued. Another task may receive messages first. The receiving agent’s own conversation
              history stays visible.
            </p>
          )}
          <button
            type="button"
            className="rd-link"
            disabled={choice.disabled}
            onClick={() => choice.change()}
          >
            Use normal delivery
          </button>
        </div>
      )}
      {choice && (!!rows?.length || empty || choice.filter === 'skip' || (rows && selected)) && (
        <label className="rd-check">
          <input
            type="checkbox"
            aria-label="Leave queued messages for later"
            aria-describedby={hint}
            checked={choice.filter === 'skip'}
            disabled={choice.disabled}
            onChange={(event) => choice.change(event.target.checked ? 'skip' : undefined)}
          />
          <span className="rd-fill rd-stack rd-tight">
            Leave queued messages for later
            <span id={hint} className="rd-muted">
              {empty && 'None queued right now. '}Skip eligible messages for this attempt only, including
              later arrivals before it starts. The next eligible task or resume can receive them. The
              receiving agent’s own conversation history stays visible.
            </span>
          </span>
        </label>
      )}
    </>
  )
}
