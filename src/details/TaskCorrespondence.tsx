import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, CornerDownRight, MessagesSquare } from 'lucide-react'
import type { Task } from '../types'
import { usePanel } from './context'
import { correspondence, isOpen, type CorrespondenceRow } from './correspondence'
import { date, kinds } from './format'
import './correspondence.css'

const MessageRow = memo(function MessageRow({
  row,
  reply,
  direct,
  moving,
}: {
  row: CorrespondenceRow
  reply: boolean
  direct?: boolean
  moving: boolean
}) {
  const { open } = usePanel()
  const description = useId()
  const { message: m, from, to, source, receipt } = row
  const kind = reply ? (m.kind === 'handoff' ? 'Handoff reply' : 'Reply') : kinds[m.kind] || 'Message'
  return (
    <button
      type="button"
      className="rd-row rd-correspondent"
      aria-label={direct ? 'Handoff to ' + to + ' · ' + receipt : undefined}
      aria-describedby={direct ? description : undefined}
      onClick={() => open({ kind: 'message', id: m.id, ...(moving && { returnToMove: true }) })}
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
})

const pageSize = 50

function Exchanges({ groups, moving }: { groups: CorrespondenceRow[][]; moving: boolean }) {
  const [page, show] = useState({ limit: pageSize, reveal: '' })
  const [active, keep] = useState<string>()
  const focused = useRef<HTMLButtonElement | null>(null)
  const reveal = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    reveal.current?.querySelector('button')?.focus()
  }, [page])

  // Open groups already lead the list. On long histories keep unanswered
  // questions and pending replies ahead of routine deliveries.
  const ordered = useMemo(() => {
    if (groups.length <= pageSize) return groups
    const pending = []
    const other = []
    for (const group of groups) {
      if (isOpen(group) && group[0].message.kind === 'question') pending.push(group)
      else other.push(group)
    }
    return pending.concat(other)
  }, [groups])

  // A new arrival or an answer can move the focused exchange off this page.
  // Retain its current rows while inspecting a receipt, never a stale copy.
  const shown = ordered.slice(0, page.limit)
  const retained = active ? ordered.findIndex((group) => group[0].message.id === active) : -1
  useLayoutEffect(() => {
    // Reordering a reply after its status changes can leave focus off screen.
    const button = focused.current
    if (button && button === document.activeElement) button.scrollIntoView({ block: 'nearest' })
  }, [retained])
  if (retained >= page.limit) shown.push(ordered[retained])
  const next = retained === page.limit ? page.limit + 1 : page.limit
  return (
    <>
      {shown.map((group) => {
        const id = group[0].message.id
        return (
          <div
            key={id}
            className="rd-exchange"
            ref={page.reveal === id ? reveal : undefined}
            onFocus={(event) => {
              if (event.target instanceof HTMLButtonElement) focused.current = event.target
              keep(id)
            }}
            onClick={() => keep(id)}
          >
            {group.map((row, index) => (
              <MessageRow key={row.message.id} row={row} reply={index === 1} moving={moving} />
            ))}
          </div>
        )
      })}
      {next < ordered.length && (
        <button
          type="button"
          className="rd-btn"
          onClick={() => show({ limit: next + pageSize, reveal: ordered[next][0].message.id })}
        >
          Show more exchanges ({ordered.length - shown.length} remaining)
        </button>
      )}
    </>
  )
}

export function TaskCorrespondence({ task, moving }: { task: Task; moving: boolean }) {
  const { p } = usePanel()
  const groups = useMemo(() => correspondence(p, task), [p, task])
  const [expanded, setExpanded] = useState(false)
  if (!groups.length) return null
  const count = groups.reduce((n, group) => n + group.length, 0)
  const pending = groups.filter(isOpen).length
  const first = groups[0][0]
  // Keep the one-click receipt when the only record is a result handoff.
  if (count === 1 && first.message.kind === 'handoff' && first.message.task === task.id)
    return <MessageRow row={first} reply={false} direct moving={moving} />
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
      {expanded && <Exchanges groups={groups} moving={moving} />}
    </details>
  )
}
