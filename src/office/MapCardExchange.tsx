import { ArrowDownLeft, ArrowUpRight } from 'lucide-react'
import { accentStyle, useMapAccents } from './mapAccents'
import { useMapLook } from './MapAppearance'
import { date } from '../details/format'
import { completionSource } from '../messageWait'
import { completionText } from '../../server/completion-text.mjs'
import type { Panel, Worker } from '../types'
import type { Frames } from './mapReplayHistory'
import './map-card-exchange.css'

export type CardExchange = {
  peer: string
  outgoing: boolean
  frame: Frames[number]
}

// Use the short heading only if this receipt actually contained that
// title. A later rename or a pasted lookalike must not rewrite history.
function updateHeading({ task, message }: Frames[number]) {
  if (!task || typeof task.title !== 'string' || !message.completionRule) return
  const source = completionSource(message, task)
  if (!source) return
  const heading = completionText({}, task)
  if (message.text !== heading && !message.text.startsWith(heading + '\n\n')) return
  return {
    source: source === 'Standing' ? 'Standing rule' : 'One-time update',
    heading:
      (source === 'Standing' ? 'Rule' : 'One-time') + ' · ' + task.title.slice(0, 160).replace(/\s+/g, ' '),
  }
}

const brief = {
  reply: 'Reply due',
  deferred: 'Deferred',
  sent: 'Pending',
  retry: 'Retry',
} as const

// Frames already have verified identities, mission scope and stable send
// order. Do not use pair rank here: an older unanswered question ranks
// above a new receipt in the inspector.
export function cardExchanges(workers: Worker[], frames: Frames) {
  const names = new Map(workers.map((w) => [w.id, w.name]))
  const cards = new Map<string, CardExchange>()
  for (let i = frames.length - 1; i >= 0 && cards.size < names.size; i--) {
    const frame = frames[i]
    const { a, b, receipt } = frame.link
    const sender = names.get(a)
    const recipient = names.get(b)
    if (!sender || !recipient || !receipt || typeof frame.message.text !== 'string') continue
    if (!cards.has(a)) cards.set(a, { peer: recipient, outgoing: true, frame })
    if (!cards.has(b)) cards.set(b, { peer: sender, outgoing: false, frame })
  }
  return cards
}

// The receipt is keyed by message so a held key cannot open a new arrival.
// After replacement, return to this agent only if focus was lost with the
// old button. A different card, chat or dialog may already own focus.
function receiptRef(button: HTMLButtonElement | null) {
  if (!button) return
  return () => {
    if (document.activeElement !== button) return
    const agent = button.closest('.map-card')?.querySelector<HTMLButtonElement>('.map-card-focus')
    queueMicrotask(() => {
      if (agent?.isConnected && !button.isConnected && document.activeElement === document.body)
        agent.focus({ preventScroll: true })
    })
  }
}

export function MapCardExchange({
  exchange: { peer, outgoing, frame },
  freeze,
  open,
}: {
  exchange: CardExchange
  freeze?: () => void
  open: (panel: Panel) => void
}) {
  const { message, link } = frame
  const { sender } = useMapAccents()
  const color = useMapLook().messageColor === 'sender' ? sender(link.a) : undefined
  const state = link.receipt?.state
  const hold = message.deliveryHold || state === 'held'
  const delivery = state && state in brief ? brief[state as keyof typeof brief] : link.receipt?.text
  const status = hold ? 'On hold' : link.queuePaused ? 'Paused' : link.inbox ? 'Inbox' : delivery
  const summary = message.text.trim().slice(0, 160).replace(/\s+/g, ' ')
  const update = updateHeading(frame)
  const description = [date(message.at), update?.source, summary].filter(Boolean).join(' · ')
  const title = [link.heading, link.state, description].join(' · ')
  const Icon = outgoing ? ArrowUpRight : ArrowDownLeft
  return (
    <button
      type="button"
      ref={receiptRef}
      className="map-card-action map-card-exchange"
      title={title}
      aria-label={'Open receipt · ' + link.heading + ' · ' + status}
      aria-description={description}
      data-warning={!!(hold || link.inbox || state === 'failed')}
      onPointerDown={freeze}
      onFocus={freeze}
      onClick={() => open({ kind: 'message', id: message.id })}
    >
      <span data-sender={color} style={color && accentStyle(color)}>
        <Icon size={13} aria-hidden />
        <bdi>
          {link.byUser ? outgoing ? 'You to ' : 'You for ' : <span>{outgoing ? 'To ' : 'From '}</span>}
          {peer}
        </bdi>
        <small>{status}</small>
      </span>
      <bdi dir="auto">{update?.heading ?? summary}</bdi>
    </button>
  )
}
