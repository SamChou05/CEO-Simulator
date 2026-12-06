import { Component, memo, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, ChevronRight, Star } from 'lucide-react'
import { deliveryLabel, pendingAssignment, type deliveryHolds } from '../messageDelivery'
import type { peerLabels } from '../peerLabels'
import type { Message, Project } from '../types'
import { usePanel } from './context'
import { date, kinds } from './format'

const pageSize = 40

// Keep the inbox's order. Give outstanding exchanges first claim on the
// extra slots so ordinary queued findings cannot bury an old reply.
function history(rows: Message[]) {
  const exchanges: number[] = []
  const deliveries: number[] = []
  const positions = new Map<string, number>()
  rows.forEach((m, index) => {
    positions.set(m.id, index)
    if (m.dismissed || m.withdrawnAt != null || (m.state === 'acted' && !m.failed)) return
    if (m.kind === 'question' || m.replyTo || m.resume || m.failed || m.deliveryHold) exchanges.push(index)
    else if (m.state === 'sent' && !pendingAssignment(m)) deliveries.push(index)
  })
  return { positions, pending: exchanges.concat(deliveries) }
}

function restoreShortcut(button: HTMLButtonElement | null) {
  button?.focus({ preventScroll: true })
}

// Measure before React inserts new rows. Afterward WebKit cannot tell a
// displaced button from one the reader had already scrolled past.
type Anchor = { row: HTMLButtonElement; body: HTMLElement; offset: number }
class ReceiptAnchor extends Component<{ active: RefObject<HTMLButtonElement | null> }> {
  getSnapshotBeforeUpdate(): Anchor | null {
    const row = this.props.active.current
    const body = row?.parentElement
    if (!row || !body || row !== document.activeElement) return null
    const item = row.getBoundingClientRect()
    const view = body.getBoundingClientRect()
    if (item.top >= view.bottom || item.bottom <= view.top) return null
    return { row, body, offset: item.top - view.top }
  }
  componentDidUpdate(_props: unknown, _state: unknown, before: Anchor | null) {
    if (!before || before.row !== document.activeElement) return
    const { row, body, offset } = before
    const shift = row.getBoundingClientRect().top - body.getBoundingClientRect().top - offset
    if (shift) body.scrollTop += shift
  }
  render() {
    return null
  }
}

export type ReceiptList = {
  rows: Message[]
  escalations: ReadonlySet<Message>
  peers: ReturnType<typeof peerLabels>
  hold: ReturnType<typeof deliveryHolds>
}

type Props = ReceiptList & {
  previews: ReadonlyMap<Message, string>
  empty?: string
  starred: (p: Project, m: Message) => boolean
}

export function useOpenReceipt() {
  const { open, foreground } = usePanel()
  // ModalFocus restores the opener without scrolling. After its layout effect,
  // reveal only that button on return, never follow foreground arrivals.
  const opener = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    if (foreground === false) return
    const row = opener.current
    opener.current = null
    if (row && row === document.activeElement) row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [foreground])

  return (button: HTMLButtonElement, id: string) => {
    opener.current = button
    open({ kind: 'message', id })
  }
}

export const ThreadMessages = memo(function ThreadMessages({
  rows,
  peers,
  hold,
  escalations,
  previews,
  empty,
  starred,
}: Props) {
  const { p, foreground } = usePanel()
  const openReceipt = useOpenReceipt()
  const { positions, pending } = useMemo(() => history(rows), [rows])
  const [page, show] = useState<{ limit: number; reveal?: string }>({ limit: pageSize })
  const [focused, keep] = useState<string>()
  const [jumpFocused, setJumpFocused] = useState(false)
  const active = useRef<HTMLButtonElement>(null)
  const jump = useRef<HTMLButtonElement>(null)
  const reveal = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    reveal.current?.focus()
  }, [page])

  if (!rows.length)
    return (
      <p className="rd-muted" role="status">
        {empty ?? 'Messages and handoffs will appear here.'}
      </p>
    )
  const shown = rows.slice(0, page.limit)
  const extras = new Set(pending.slice(0, page.limit))
  // A burst of arrivals or an answer resolving must not unmount the
  // focused receipt. Never keep its old content across snapshots.
  const retained = focused && positions.get(focused)
  if (typeof retained === 'number') extras.add(retained)
  let next = page.limit
  for (const index of [...extras].sort((a, b) => a - b)) {
    if (index < page.limit) continue
    shown.push(rows[index])
    if (index === next) next++
  }
  const target = rows[pending[0]]
  return (
    <>
      {(rows.length > pageSize || jumpFocused) && (
        <div className="rd-inline rd-wrap rd-space">
          <span className="rd-muted">
            {shown.length} of {rows.length} messages
          </span>
          {/* A changed endpoint cancels a held Space or click. Keep keyboard focus on the shortcut. */}
          {(target || jumpFocused) && (
            <button
              type="button"
              className="rd-link"
              key={target?.id}
              aria-disabled={!target}
              ref={jumpFocused && foreground !== false ? restoreShortcut : undefined}
              onFocus={() => {
                keep(undefined)
                setJumpFocused(true)
              }}
              onBlur={() => setJumpFocused(false)}
              onClick={() => jump.current?.focus()}
            >
              {target ? `Jump to pending (${pending.length})` : 'No pending messages'}
            </button>
          )}
        </div>
      )}
      {foreground !== false && <ReceiptAnchor active={active} />}
      {shown.map((m) => (
        <button
          type="button"
          className="rd-row"
          data-thread-receipt={m.id}
          key={m.id}
          ref={m === target ? jump : m.id === page.reveal ? reveal : undefined}
          onFocus={(event) => {
            active.current = event.currentTarget
            keep(m.id)
          }}
          onClick={(event) => {
            keep(m.id)
            openReceipt(event.currentTarget, m.id)
          }}
        >
          <div className="rd-stack rd-tight rd-fill">
            <span className="rd-inline rd-wrap">
              {starred(p, m) && (
                <Star role="img" aria-label="Starred" size={13} color="var(--active)" fill="var(--active)" />
              )}
              <bdi>{peers.sender(m)}</bdi> <ArrowRight size={13} /> <bdi>{peers.name(m.to)}</bdi>
            </span>
            <span className="rd-copy">{previews.get(m) ?? m.text}</span>
            <span className="rd-muted">
              {kinds[m.kind]} · {deliveryLabel(m, hold(m), escalations.has(m))} · {date(m.at)}
            </span>
          </div>
          <ChevronRight size={14} />
        </button>
      ))}
      {next < rows.length && (
        <button
          type="button"
          className="rd-btn"
          onClick={() => show({ limit: next + pageSize, reveal: rows[next].id })}
        >
          Show more messages ({rows.length - shown.length} remaining)
        </button>
      )}
    </>
  )
})
