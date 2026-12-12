import { useId, useMemo, useState } from 'react'
import { ChevronRight, CornerDownRight, MessagesSquare } from 'lucide-react'
import type { Message, Project, Task } from '../types'
import { unsentQuestion } from '../../server/message-source.mjs'
import { usePanel } from './context'
import { correspondence, isOpen, type CorrespondenceRow } from './correspondence'
import { date, kinds } from './format'
import { holdsQuestion } from './StopReview'
import { effortHoldsDelivery } from '../messageDelivery'
import './correspondence.css'

function onHold(p: Project, m: Message) {
  if (m.state !== 'sent' || m.failed || m.dismissed) return false
  if (unsentQuestion(p, m)) {
    const [sender, duplicate] = p.workers.filter((w) => w.id === m.from)
    if (!duplicate && sender?.run?.stop && sender.run.task === m.task) return true
    if (p.issues.some((issue) => holdsQuestion(p, issue, m))) return true
  }
  return p.issues.some(
    (i) => effortHoldsDelivery(i, m) || (!i.closed && i.kind === 'exchange' && i.deliveries?.includes(m.id)),
  )
}

function MessageRow({ row, reply, direct }: { row: CorrespondenceRow; reply: boolean; direct?: boolean }) {
  const { p, open } = usePanel()
  const description = useId()
  const { message: m, from, to, source } = row
  const kind = reply ? (m.kind === 'handoff' ? 'Handoff reply' : 'Reply') : kinds[m.kind] || 'Message'
  const receipt = onHold(p, m) ? 'On hold' : row.receipt
  return (
    <button
      type="button"
      className="rd-row rd-correspondent"
      aria-label={direct ? 'Handoff to ' + to + ' · ' + receipt : undefined}
      aria-describedby={direct ? description : undefined}
      onClick={() => open({ kind: 'message', id: m.id })}
    >
      {reply && <CornerDownRight size={14} aria-hidden />}
      <span id={description} className="rd-fill">
        <span className="rd-inline rd-wrap">
          <span className="rd-name">
            <bdi title={from}>{from}</bdi> → <bdi title={to}>{to}</bdi>
          </span>
          <span className={m.failed && !m.dismissed ? 'rd-warn' : 'rd-muted'}>{receipt}</span>
        </span>
        <span className="rd-ellipsis">
          {kind} · {m.text?.slice(0, 160)}
        </span>
        {m.kind === 'handoff' && m.remaining && !m.dismissed && m.state !== 'acted' && (
          <span className="rd-ellipsis">Remaining · {m.remaining.slice(0, 160)}</span>
        )}
        <span className="rd-muted">
          {source}
          {Number.isFinite(m.at) && ' · ' + date(m.at)}
        </span>
      </span>
      <ChevronRight size={14} aria-hidden />
    </button>
  )
}

export function TaskCorrespondence({ task }: { task: Task }) {
  const { p } = usePanel()
  const groups = useMemo(() => correspondence(p, task), [p, task])
  const [expanded, setExpanded] = useState(false)
  if (!groups.length) return null
  const count = groups.reduce((n, group) => n + group.length, 0)
  const pending = groups.filter(isOpen).length
  const first = groups[0][0]
  // Keep the one-click receipt when the only record is a result handoff.
  if (count === 1 && first.message.kind === 'handoff' && first.message.task === task.id)
    return <MessageRow row={first} reply={false} direct />
  return (
    <details
      className="rd-deps rd-evidence rd-correspondence"
      onToggle={(e) => setExpanded(e.currentTarget.open)}
    >
      <summary>
        <MessagesSquare size={16} aria-hidden />
        <span className="rd-fill">Correspondence ({count})</span>
        {pending > 0 && <span>{pending} open</span>}
        <ChevronRight size={15} aria-hidden />
      </summary>
      {expanded &&
        groups.map((group) => (
          <div key={group[0].message.id} className="rd-exchange">
            {group.map((row, index) => (
              <MessageRow key={row.message.id} row={row} reply={index === 1} />
            ))}
          </div>
        ))}
    </details>
  )
}
