import { usePanel } from '../details/context'
import { date, kinds } from '../details/format'
import { deliveryHolds, deliveryLabel, pendingAssignment } from '../messageDelivery'
import { unique } from '../records'
import type { peerHold } from '../../server/recovery/peer-hold.mjs'

export type Hold = NonNullable<ReturnType<typeof peerHold>>

// The parent matches this inspection to the current snapshot. Only use
// live records for display labels, never to discover more receipts.
export function PeerHold({ hold }: { hold: Hold }) {
  const { p, open, busy } = usePanel()
  const held = deliveryHolds(p)
  function name(id: string | null) {
    if (id === null) return 'You'
    const worker = unique(p.workers, id)
    if (!worker?.name) return id
    const key = worker.name.toLowerCase()
    const duplicate = key === 'you' || p.workers.some((w) => w !== worker && w.name?.toLowerCase() === key)
    return worker.name + (duplicate ? ' (' + id + ')' : '')
  }

  const linked = hold.hasLinked
  const manual = hold.related || linked
  const task = unique(p.tasks, hold.task)
  const delegated = hold.related && (task?.parent || p.tasks.some((t) => t.parent === hold.task))
  const owner = unique(p.workers, hold.worker)
  const origin = owner && unique(owner.chat ?? [], hold.attempt)
  const shown = hold.messages.length
  return (
    <section aria-label="Recovery blockers" className="rd-stack rd-tight">
      <strong role="status">Original result review blocked</strong>
      {manual ? (
        <p>
          {hold.related &&
            (delegated
              ? 'This assignment is part of delegated work. '
              : task?.continuation
                ? 'This turn continued an earlier assignment. '
                : 'This turn included an exchange with another agent or a user message. ')}
          {linked && 'A message is linked to this task. Replying or dismissing it won’t remove that link. '}
          Review the conversation and checkout manually.
        </p>
      ) : (
        <p>
          Inspect the pending messages. Once the exchanges are resolved, review the original result again.
        </p>
      )}
      {(manual || !shown) && owner && (
        <div>
          <button
            type="button"
            className="rd-link"
            disabled={busy}
            onClick={() =>
              open({
                kind: 'thread',
                id: hold.worker,
                ...(origin?.role === 'user' && { source: hold.attempt }),
              })
            }
          >
            Open original conversation
          </button>
        </div>
      )}
      {hold.total > 0 && (
        <span className="rd-muted">
          {hold.total} blocking message{hold.total === 1 ? '' : 's'}
          {shown < hold.total &&
            (shown
              ? ' · Showing ' + shown + ' verified link' + (shown === 1 ? '' : 's')
              : ' · No verified links')}
        </span>
      )}
      {hold.messages.map((row, index) => {
        const m = unique(p.messages, row.id)
        if (!m) return null
        const from = (m.createdByUser && row.from ? 'You for ' : '') + name(row.from)
        const to = name(row.to)
        const kind = kinds[row.kind]
        const scope = row.linked
          ? 'Linked to task'
          : pendingAssignment(m)
            ? 'Held for later'
            : 'Open exchange'
        const status = deliveryLabel(m, held(m))
        const sent = date(row.at)
        // Several receipts can have identical participants, kind and displayed minute.
        const action = shown > 1 ? `Open receipt ${index + 1}` : 'Open receipt'
        return (
          <button
            key={row.id}
            type="button"
            className="rd-row"
            disabled={busy}
            aria-label={`${action} · ${kind} from ${from} to ${to} · ${scope} · ${status} · ${sent}`}
            onClick={() => open({ kind: 'message', id: row.id })}
          >
            <span className="rd-fill">
              <span className="rd-name">
                <bdi>{from}</bdi> → <bdi>{to}</bdi>
              </span>
              <span className="rd-inline rd-muted">
                {kind} · {scope} · {status}
              </span>
              <span className="rd-inline rd-space rd-wrap">
                <span className="rd-muted">{sent}</span>
                <span className="rd-link">{action}</span>
              </span>
            </span>
          </button>
        )
      })}
    </section>
  )
}
