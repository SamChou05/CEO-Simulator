import { saveDraft } from './runtime-writes.mjs'
import { createHash } from 'node:crypto'
import { toolResult } from './codex.mjs'
import { claimPeerSteer, prunePeerGuards } from './peer-guard.mjs'
import { restorePeerTask } from './peer-question.mjs'
import { schedule } from './scheduling.mjs'
import { id } from './store.mjs'
import { requestDigest } from './request-digest.mjs'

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

// A child report already wakes a waiting lead. Give a live tool caller a
// chance to avoid spending another turn on the same handoff. Preserve
// explicit delivery choices, question replies and user-authored sends.
function checkLeadHandoff(c, p, w, args) {
  if (args.kind !== 'handoff' || args.defer !== undefined || args.replyTo || !w.run.task) return
  const child = p.tasks.find((t) => t.id === w.run.task && t.worker === w.id)
  if (!child?.parent) return
  const parent = p.tasks.find((t) => t.id === child.parent)
  if (parent?.status !== 'waiting' || !parent.deps.includes(child.id)) return
  const lead = c.pick(p, args.to)
  if (lead.id !== parent.worker || lead.run) return
  throw new Error(
    'Handoff not sent. Your lead is waiting for this subtask and will receive your final answer automatically. Include the result, files and remaining work there. For a separate handoff, set defer to true for the next assignment or false to wake the lead now.',
  )
}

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
    if (q.tool === 'relay_send') checkLeadHandoff(c, p, w, args)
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

// Older acknowledgments ignored a supplied review version. Their receipts
// cannot attest to this check, even with the same request body.
const reviewedAck = (a) => a.type === 'ack' && a.expectedAnswerVersion !== undefined
function messageDigest(a) {
  if (a.type === 'message' && Object.hasOwn(a, 'expectedReply'))
    return requestDigest(['reviewed-reply-message-v1', a])
  return requestDigest(reviewedAck(a) ? ['reviewed-peer-ack-v1', a] : a)
}

export function manualMessage(a) {
  return { op: 'action:' + a.key.trim(), messageRequest: messageDigest(a), ack: a.type === 'ack' }
}

export function checkMessageReplay(a, receipt) {
  if (reviewedAck(a) && !receipt.messageRequest)
    throw new Error('This request key cannot confirm the reviewed question.')
  if (receipt.messageRequest && receipt.messageRequest !== messageDigest(a))
    throw new Error(
      'This request key belongs to another message. Check the original delivery before sending again.',
    )
}

// A reply changes two message records and may close an inbox item. Persist
// those effects and the matching RPC receipt before dispatching a recipient.
export function recordPeer(c, p, ticket, { send, source, result, byUser, notice }) {
  // An unbound message or handoff wakes the asker on its own and again
  // when this dedicated question turn returns its final answer. Check
  // before publishing either a tool send or an imported final-line send.
  if (send?.from && send.kind !== 'question' && !source && !byUser && !send.defer) {
    const sender = p.workers.find((w) => w.id === send.from)
    const question = c.questionTurns.unanswered(sender?.run)
    if (question?.from === send.to)
      throw new Error(
        'Answer the open question with relay_send using replyTo set to ' +
          JSON.stringify(question.id) +
          '. For a separate finding or handoff, use defer: true.',
      )
  }
  const event = { id: id(), at: Date.now(), ...notice }
  const acted = source && { state: 'acted', result, actedAt: event.at, actedByUser: byUser }
  const blocker =
    send && source && p.issues.find((i) => !i.closed && i.peerQuestion && i.message === source.id)
  // A developer answering an escalation isn't reporting on the
  // specialist's current assignment.
  if (blocker && ticket?.ack) delete send.task
  // This path records a reply without adding guidance. Bind the choice to
  // the exact reply, alongside its closure in the same SQLite transaction.
  const closure = blocker && {
    closed: result,
    ...(byUser && ticket?.ack && { peerReply: { id: send.id, decision: null } }),
  }
  if (ticket) {
    const receipt = ticket.messageRequest
      ? { messageRequest: ticket.messageRequest, result: send?.id ?? source.id }
      : { signature: ticket.signature, response: toolResult(send ? { message: send.id } : { acted: true }) }
    const messages = p.messages.map((m) => (m === source ? { ...m, ...acted } : m))
    if (send) messages.unshift(send)
    const draft = {
      ...p,
      messages,
      tasks: p.tasks.map((t) => ({ ...t })),
      issues: blocker ? p.issues.map((i) => (i === blocker ? { ...i, ...closure } : i)) : p.issues,
      calls: { ...p.calls, [ticket.op]: receipt },
      events: [event, ...p.events].slice(0, 200),
      peerGuards: p.peerGuards?.map((g) => ({ ...g })),
    }
    if (blocker) restorePeerTask(draft, blocker, source)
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
  if (blocker) {
    Object.assign(blocker, closure)
    restorePeerTask(p, blocker, source)
  }
  if (send) p.messages.unshift(send)
  // A notification (including an overlap warning or automatic answer) is
  // already observed. Never let it flush a storage hold and start a steer.
  if (!ticket) return byUser ? c.save(p, event) : c.observe(p, event)
  schedule(p)
  c.changed()
}

// The live lock, recipient attempt and peer limit belong to one reservation.
// File-overlap reminders also steer the editing worker, without a message.
export function reservePeerSteer(c, p, w, m) {
  if (c.runtimeWrites.hold(p)) return false
  const r = w.run
  const draft = { ...p, peerGuards: p.peerGuards?.map((g) => ({ ...g })) }
  const hold = claimPeerSteer(draft, m)
  if (hold) {
    p.peerGuards = draft.peerGuards
    p.peerGuardSequence = draft.peerGuardSequence
    c.activity(p, w.id, 'message', hold.title, hold.message, hold.reason)
    // Allow unrelated senders behind a newly held message.
    queueMicrotask(() => c.pump(p))
    return false
  }
  draft.workers = p.workers.map((x) => (x === w ? { ...w, run: { ...r, steering: true } } : x))
  if (m) draft.messages = p.messages.map((x) => (x === m ? { ...m, attempt: r.key } : x))
  try {
    saveDraft(c, p, draft)
  } catch {
    if (m)
      c.failedDelivery(
        p,
        w,
        m,
        'The message was not sent because Relay could not save the delivery. Choose Resume to send it or Dismiss to leave it unsent.',
      )
    else c.activity(p, w.id, 'warning', 'Could not send the file overlap reminder to this turn.', r.task)
    return false
  }
  if (draft.peerGuards) p.peerGuards = draft.peerGuards
  r.steering = true
  if (m) m.attempt = r.key
  c.changed()
  return true
}
