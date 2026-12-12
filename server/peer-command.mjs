import { saveDraft } from './runtime-writes.mjs'
import { createHash } from 'node:crypto'
import { toolResult } from './codex.mjs'
import { prunePeerGuards } from './peer-guard.mjs'
import { schedule } from './scheduling.mjs'
import { id } from './store.mjs'

// A legacy relay_send response identified its message but did not store
// the invocation. Recover only a verifiable send from this assignment.
// An old {acted:true} response alone cannot prove which message was acted on.
function priorSend(p, w, q, previous) {
  if (q.tool !== 'relay_send' || !w.run.task) return false
  let message
  try {
    const value = JSON.parse(previous.contentItems[0].text)
    message = p.messages.find((m) => m.id === value.message)
  } catch {
    return false
  }
  const a = q.arguments
  if (!message || !a || message.createdByUser || message.from !== w.id || message.task !== w.run.task)
    return false
  const target = p.workers.find((worker) => worker.id === message.to)
  return (
    target &&
    (target.id === a.to || target.name === a.to) &&
    message.kind === a.kind &&
    message.text === a.text &&
    message.files === (a.files || '') &&
    message.remaining === (a.remaining || '') &&
    message.replyTo === (a.replyTo || undefined) &&
    !!message.defer === !!a.defer
  )
}

export const peerKey = (w, callId) => 'peer:' + JSON.stringify([w.id, callId])

// Bind retries to the logical assignment or dedicated delivery. Resuming
// changes the run and turn IDs. A different tool or payload is never a retry.
function peerCommand(c, p, w, q, request) {
  if (typeof q.callId !== 'string' || !q.callId) return toolResult('Missing peer call ID.', false)
  const op = peerKey(w, q.callId)
  const scope = w.run.task ? ['task', w.run.task] : ['delivery', w.run.delivery]
  const args = q.arguments ?? {}
  const fields = Object.keys(args)
    .sort()
    .map((key) => [key, args[key]])
  const signature = createHash('sha256')
    .update(JSON.stringify([q.tool, scope, fields]))
    .digest('hex')
  const conflict = () =>
    toolResult('This call ID belongs to different work. Check the conversation before retrying.', false)
  const saved = p.calls[op]
  if (saved) return saved.signature === signature ? saved.response : conflict()
  const previous = p.calls['tool:' + w.id + ':' + q.callId]
  if (previous) return priorSend(p, w, q, previous) ? previous : conflict()
  try {
    c.agent(p, w, q.tool, args, request, { op, signature })
    return p.calls[op].response
  } catch (error) {
    // Notification or delivery can fail after the message has committed.
    return p.calls[op]?.response ?? toolResult(error.message, false)
  }
}

export function requestPeer(c, p, w, q, request) {
  const run = w.run
  const response = peerCommand(c, p, w, q, request)
  if (w.run !== run || run.finishing || run.stop) return
  try {
    c.client.answer(request, response)
  } catch (error) {
    // The pipe may close after commit but before the transport reports
    // offline. Preserve the receipt for an exact retry on reconnect.
    if (c.client.online && error.message !== 'Codex is offline') throw error
  }
}

// A reply changes two message records and may close an inbox item. Persist
// those effects and the matching RPC receipt before dispatching a recipient.
export function recordPeer(c, p, ticket, { send, source, result, byUser, notice }) {
  const event = { id: id(), at: Date.now(), ...notice }
  const acted = source && { state: 'acted', result, actedAt: event.at, actedByUser: byUser }
  const blocker =
    send && source && p.issues.find((i) => !i.closed && i.peerQuestion && i.message === source.id)
  if (ticket) {
    const response = toolResult(send ? { message: send.id } : { acted: true })
    const receipt = { signature: ticket.signature, response }
    const messages = p.messages.map((m) => (m === source ? { ...m, ...acted } : m))
    if (send) messages.unshift(send)
    const draft = {
      ...p,
      messages,
      tasks: p.tasks.map((t) => ({ ...t })),
      issues: blocker ? p.issues.map((i) => (i === blocker ? { ...i, closed: result } : i)) : p.issues,
      calls: { ...p.calls, [ticket.op]: receipt },
      events: [event, ...p.events].slice(0, 200),
      peerGuards: p.peerGuards?.map((g) => ({ ...g })),
    }
    prunePeerGuards(draft)
    schedule(draft)
    saveDraft(c, p, draft, [event])
    p.calls[ticket.op] = receipt
    p.events = draft.events
    if (draft.peerGuards) p.peerGuards = draft.peerGuards
    else delete p.peerGuards
  }
  // Preserve the live instances referenced by in-flight turns and issues.
  if (source) Object.assign(source, acted)
  if (blocker) blocker.closed = result
  if (send) p.messages.unshift(send)
  if (!ticket) return c.save(p, event)
  schedule(p)
  c.changed()
}
