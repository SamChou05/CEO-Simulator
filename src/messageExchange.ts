import { deliveryHolds, deliveryLabel, type DeliveryHold } from './messageDelivery'
import { pausedRecipientIndex } from './attention/pausedRecipient.mjs'
import type { Message, Project, Task, Worker } from './types'

function index<T>(rows: T[], key: (row: T) => string | undefined) {
  const byId = new Map<string, T | undefined>()
  for (const row of rows) {
    const id = key(row)
    if (typeof id === 'string' && id.trim()) byId.set(id, byId.has(id) ? undefined : row)
  }
  return byId
}

export type MessageLinks = {
  origin?: Task
  question?: Message
  reply?: Message
  request?: Task
  paused?: Worker
  hold?: DeliveryHold
  replyHold?: DeliveryHold
}

// The question is acted on when the answer is authored. The answer has
// its own delivery, receipt and action. Never infer a pair by text, names
// or time, or use a recipient's unrelated active task as the request.
export function messageLinks(p: Project) {
  const hold = deliveryHolds(p)
  const paused = pausedRecipientIndex(p)
  const messages = index(p.messages, (m) => m.id)
  const replies = index(p.messages, (m) => m.replyTo)
  const tasks = index(p.tasks, (t) => t.id)
  const workers = index(p.workers, (w) => w.id)
  return (m: Message): MessageLinks | undefined => {
    if (messages.get(m.id) !== m) return
    const origin = m.task ? tasks.get(m.task) : undefined
    const question = m.replyTo ? messages.get(m.replyTo) : m
    const reply = question && replies.get(question.id)
    if (
      !question?.from ||
      question.replyTo ||
      question.kind !== 'question' ||
      question.state !== 'acted' ||
      question.dismissed ||
      !reply ||
      messages.get(reply.id) !== reply ||
      !['message', 'handoff'].includes(reply.kind) ||
      !workers.get(question.from) ||
      !workers.get(question.to) ||
      question.from === question.to ||
      reply.from !== question.to ||
      reply.to !== question.from ||
      (question.result !== undefined && question.result !== reply.text) ||
      ('resume' in reply && reply.resume !== undefined && reply.resume !== question.task)
    )
      return { origin, hold: hold(m), paused: paused(m) }
    return {
      origin,
      question,
      reply,
      hold: hold(m),
      replyHold: hold(reply),
      paused: paused(reply),
      request: question.task ? tasks.get(question.task) : undefined,
    }
  }
}

export function messageCaption(m: Message, links: MessageLinks) {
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
      const start = offset > 8 ? offset : 0
      const snippet = (start ? '…' : '') + text.slice(start, start + 120).replace(/\s+/g, ' ')
      return { source, preview: label ? label + ' · ' + snippet : snippet, label }
    }
  }
  return { source }
}
