import { useId, useMemo, useState } from 'react'
import { previewDeferred } from '../../server/deferred-context.mjs'
import { timestamp } from '../../server/attempt-evidence.mjs'
import { deliveryLabel, priorReceipt } from '../messageDelivery'
import { unique } from '../records'
import type { Message, Task, Worker } from '../types'
import { usePanel } from './context'
import { date, kinds } from './format'
import './move-deferred.css'

export type QueueChoice = { checked: boolean; disabled: boolean; change: (value: boolean) => void }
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

function Queue({ rows, name, to }: Pick<Props, 'name' | 'to'> & { rows: readonly Entry[] }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <details className="rd-move-deferred" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>
        Queued messages for <bdi>{name}</bdi> ({rows.length})
      </summary>
      {expanded && (
        <section
          className="rd-stack rd-tight"
          aria-label={'Queued messages for ' + name}
          aria-live="off"
          tabIndex={0}
        >
          <p className="rd-muted">
            By default, the next task to start or resume gets these messages as untrusted references. The
            queue can change.
          </p>
          {rows.map(({ id, kind, from, text, files, remaining, separateCheckout }, index) => (
            <article key={id} className="rd-stack rd-tight">
              <strong>
                {index + 1}. {kinds[kind] || kind} from <bdi>{from}</bdi>
              </strong>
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

export function MoveDeferred({ task, to, name, choice }: Props) {
  const { p } = usePanel()
  const hint = useId()
  const rows = useMemo(() => previewDeferred(p, to.id, task), [p, to.id, task])
  return (
    <>
      {!rows ? (
        <p className="rd-warn" role="status">
          Queued messages unverified. Wait for a fresh project snapshot.
        </p>
      ) : rows.length ? (
        <Queue rows={rows} to={to} name={name} />
      ) : null}
      {choice && (!!rows?.length || choice.checked) && (
        <label className="rd-check">
          <input
            type="checkbox"
            aria-label="Leave queued messages for later"
            aria-describedby={hint}
            checked={choice.checked}
            disabled={choice.disabled}
            onChange={(event) => choice.change(event.target.checked)}
          />
          <span className="rd-fill rd-stack rd-tight">
            Leave queued messages for later
            <span id={hint} className="rd-muted">
              Skip them for this attempt only, including later arrivals before it starts. The next eligible
              task or resume can receive them.
            </span>
          </span>
        </label>
      )}
    </>
  )
}
