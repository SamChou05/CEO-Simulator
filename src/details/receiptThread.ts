import { unique } from '../records'
import type { Message, Panel, Project, Worker } from '../types'

// Only receipt links need this extra identity. Ordinary source links can
// intentionally target a user message, a reply, or an activity event.
type ReceiptThread = Panel & { peerOrigin?: ReturnType<typeof origin> }

function origin(p: Project, w: Worker, m: Message) {
  if (
    !m.id.trim() ||
    !Array.isArray(w.chat) ||
    !Number.isSafeInteger(m.at) ||
    m.from === m.to ||
    !unique(p.workers, m.to) ||
    (m.from != null && !unique(p.workers, m.from))
  )
    return

  // Thread synthesizes outbound rows. An existing local ID would shadow
  // that row. Incoming links require the recorded peer input, not a
  // synthetic fallback, and never match on the rendered message text.
  const rows = w.chat.filter((c) => c.id === m.id)
  const [row] = rows
  if (w.id === m.from) {
    if (rows.length) return
  } else if (
    w.id !== m.to ||
    (m.state !== 'received' && m.state !== 'acted') ||
    rows.length !== 1 ||
    row.role !== 'peer' ||
    !Number.isSafeInteger(m.receivedAt) ||
    row.at !== m.receivedAt
  )
    return

  // Navigation lives only in the open panel stack. Names, delivery state
  // and action summaries may change without replacing the original send.
  return [
    p.id,
    w.id,
    m.id,
    m.at,
    m.kind,
    m.from,
    m.to,
    m.task,
    m.replyTo,
    m.resume,
    m.text,
    m.files,
    m.remaining,
    m.createdByUser,
    row?.at,
    row?.text,
  ] as const
}

export function receiptThread(p: Project, id: string, m: Message): ReceiptThread {
  const worker = unique(p.workers, id)
  const peerOrigin = worker && unique(p.messages, m.id) === m && origin(p, worker, m)
  return { kind: 'thread', id, ...(peerOrigin && { source: m.id, peerOrigin }) }
}

export function receiptMatches(panel: ReceiptThread, p: Project, w: Worker, m?: Message) {
  const previous = panel.peerOrigin
  if (!previous) return true
  const current = m && origin(p, w, m)
  return current?.every((value, i) => value === previous[i])
}
