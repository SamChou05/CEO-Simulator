import { inboxQuestions } from './inboxQuestions'
import { messagePairs } from '../server/message-pairs.mjs'
import { deliveryHolds, deliveryLabel, type DeliveryHold } from './messageDelivery'
import { pausedRecipientIndex } from '../server/paused-recipient.mjs'
import type { Message, Project, Task, Worker } from './types'

export type MessageLinks = {
  origin?: Task
  question?: Message
  reply?: Message
  request?: Task
  paused?: Worker
  hold?: DeliveryHold
  replyHold?: DeliveryHold
  inbox?: boolean
}

export function messageLinks(p: Project) {
  const pair = messagePairs(p)
  const hold = deliveryHolds(p)
  const inbox = inboxQuestions(p)
  const paused = pausedRecipientIndex(p)
  return (m: Message): MessageLinks | undefined => {
    const links = pair(m)
    if (!links) return
    const { origin, question, reply, request } = links
    if (!reply) return { origin, hold: hold(m), paused: paused(m), inbox: inbox.has(m) }
    return { origin, question, reply, request, hold: hold(m), replyHold: hold(reply), paused: paused(reply) }
  }
}

export function messageCaption(m: Message, links: MessageLinks) {
  if (links.inbox) return 'Question · Answer in Inbox'
  if (m === links.question && links.reply)
    return links.paused
      ? 'Question · Reply queue paused'
      : 'Question · Reply ' + deliveryLabel(links.reply, links.replyHold).toLowerCase()
  const caption = m === links.reply ? (m.kind === 'handoff' ? 'Handoff · Reply' : 'Reply') : m.kind
  return links.paused ? caption + ' · Queue paused' : caption
}

// Search the actual content. Render only a small window around a hit, with
// its source explicit when the hit came from another part of the exchange.
export function messageSearch(m: Message, links: MessageLinks, terms: string[]) {
  const fields: [string, string?][] = [
    ['', m.text],
    [m.kind === 'question' ? 'Answer' : 'Action', m.result],
    ['Files', m.files],
    ['Remaining', m.remaining],
    ['Task', links.origin?.title],
  ]
  if (links.reply && links.question) {
    if (links.reply === m) {
      fields.push(['Question', links.question.text], ['Requesting task', links.request?.title])
    } else {
      if (!m.result) fields.push(['Answer', links.reply.text])
      fields.push(
        ['Reply action', links.reply.result],
        ['Reply files', links.reply.files],
        ['Remaining work', links.reply.remaining],
      )
    }
  }
  const source = fields.map(([, text]) => text)
  for (const [label, text] of fields) {
    if (!text) continue
    const lower = text.toLowerCase()
    for (const term of terms) {
      if (!term) continue
      const at = lower.indexOf(term)
      if (at < 0) continue
      // A lowercase character can expand, e.g. İ. Convert the folded
      // offset back before taking a window of original, selectable text.
      let offset = at
      if (lower.length !== text.length) {
        let count = 0
        offset = 0
        for (const char of text) {
          count += char.toLowerCase().length
          if (count > at) break
          offset += char.length
        }
      }
      const start = text.length > 120 && offset > 8 ? offset : 0
      const snippet = (start ? '…' : '') + text.slice(start, start + 120).replace(/\s+/g, ' ')
      return { source, preview: label ? label + ' · ' + snippet : snippet, label }
    }
  }
  return { source }
}
