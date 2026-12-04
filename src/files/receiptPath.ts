import { agentLabel } from '../agentLabel'
import { mapMessage } from '../office/mapMessage'
import { unique } from '../records'
import type { Project } from '../types'
import { replyCheckout, replyPath } from './replyPath'

// A handoff references current files. It does not prove where any historical
// revision lived. Only make explicit paths actionable, retaining the original
// field verbatim, including separators, prose and unsupported addresses.
export function receiptPaths(p: Project, id: string) {
  const message = mapMessage(p, id)
  if (
    !message?.from ||
    message.noteSource ||
    message.updateId ||
    message.missionQuestion ||
    typeof message.files !== 'string' ||
    !message.files ||
    message.files.length > 4096
  )
    return
  const sender = unique(p.workers, message.from)
  const checkout = replyCheckout(p, message.from)
  if (!sender || !checkout) return
  const receipt = {
    id,
    identity: JSON.stringify([message.at, message.kind, message.from, message.to, message.files]),
  }
  const parts = message.files.split(/(,\s+|[\r\n]+)/).map((text, i) => {
    if (i % 2 !== 0 || i > 62) return { text }
    const value = text.trim()
    const ref = replyPath(value, checkout.root)
    if (!ref) return { text }
    return { text, ref }
  })
  if (!parts.some((part) => part.ref)) return
  return { receipt, parts, checkout, sender: sender.id, name: agentLabel(p.workers, sender) ?? sender.name }
}
