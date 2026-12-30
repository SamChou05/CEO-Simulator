import { codingTrace } from './coding-trace.mjs'
import { createHash } from 'node:crypto'
import { input } from './codex.mjs'
import { addChat } from './conversation.mjs'
import { saveDraft } from './runtime-writes.mjs'
import { id } from './store.mjs'
import { short } from './turn-context.mjs'
import { check, required } from './validation.mjs'

const uncertain = 'Steering delivery is uncertain. Check the original turn before sending a new message.'
const conflict = 'This request key belongs to a different steering message.'
const stale = 'The original turn ended or changed. Review the current work before sending a new message.'

function signature(action) {
  check(action.type === 'chat' && typeof action.worker === 'string', conflict)
  check(action.expectedTurnId === undefined || typeof action.expectedTurnId === 'string', conflict)
  const fields = [action.worker, action.expectedTurnId, required(action.text, 'Message')]
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

// Do not treat an unconfirmed key as fresh work, even on a different
// attempt of the same assignment. Only an explicit rejection is retryable.
export function replaySteer(c, p, a, key, receipt) {
  check(receipt.signature === signature(a), conflict)
  const inflight = c.inflight.get(JSON.stringify([p.id, key]))
  if (inflight && receipt.state === 'pending') return { result: inflight }
  if (receipt.state === 'accepted') return { result: undefined }
  check(receipt.state === 'rejected', uncertain)
  const w = p.workers.find((worker) => worker.id === receipt.worker)
  check(
    w && w.codex === receipt.thread && w.run?.key === receipt.attempt && w.run?.turn === receipt.turn,
    stale,
  )
}

export function recoverSteers(c, p, matches = () => true) {
  const events = []
  for (const entry of Object.values(p.calls)) {
    const receipt = entry?.steer
    if (receipt?.state !== 'pending' || !matches(receipt.worker)) continue
    receipt.state = 'uncertain'
    events.push({
      id: id(),
      at: Date.now(),
      worker: receipt.worker,
      kind: 'warning',
      text: uncertain,
      ref: receipt.ref,
    })
  }
  if (events.length) c.observe(p, ...events)
}

// A local receipt prevents blind resubmission. The client message ID
// permits history reconciliation, not a guarantee of provider deduplication.
export async function directSteer(c, p, w, a, text) {
  const run = w.run
  check(w.id === a.worker && run.key && w.codex, stale)
  check(!c.runtimeWrites.hold(p), 'Resolve the project storage warning before steering this turn.')
  const op = 'action:' + a.key.trim()
  const receipt = {
    signature: signature(a),
    worker: w.id,
    thread: w.codex,
    turn: run.turn,
    attempt: run.key,
    message: id(),
    ref: run.task || run.delivery,
    at: Date.now(),
    state: 'pending',
  }
  const entry = { steer: receipt }
  // No lock, chat line or ambiguous question answer on a failed reservation.
  saveDraft(c, p, { ...p, calls: { ...p.calls, [op]: entry } })
  p.calls[op] = entry
  run.steering = true
  c.questionTurns.steer(run)
  let rejected = false
  let accepted = false
  try {
    const result = await c.client.rpc('turn/steer', {
      threadId: receipt.thread,
      expectedTurnId: receipt.turn,
      clientUserMessageId: receipt.message,
      input: input(text),
    })
    // Codex validates turnId on the wire. Other transports may acknowledge
    // with a void return, but must never identify a different turn.
    accepted = result?.turnId === undefined || result.turnId === receipt.turn
  } catch (error) {
    rejected = error?.code === 'CODEX_RPC_REJECTED'
  } finally {
    run.steering = false
  }
  // A disconnect may already have retired this exact request. Never
  // unlock, steer or append a line to a replacement turn on its behalf.
  check(receipt.state === 'pending', uncertain)
  try {
    if (accepted) {
      codingTrace(run)?.event('steer.accepted')
      receipt.state = 'accepted'
      addChat(w, 'user', text, receipt.message, receipt.at)
      c.activity(p, w.id, 'steer', 'Updated direction', receipt.message, short(text))
      return
    }
    if (rejected) codingTrace(run)?.event('steer.rejected')
    receipt.state = rejected ? 'rejected' : 'uncertain'
    const reason = rejected
      ? 'Codex rejected this steering message. Retry only on the original turn.'
      : uncertain
    c.activity(p, w.id, 'warning', reason, receipt.ref)
    throw new Error(reason)
  } finally {
    if (w.run === run) c.pump(p)
  }
}
