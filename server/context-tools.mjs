import { createHash } from 'node:crypto'
import { rememberDelegationScope } from './delegation-deps.mjs'
import { assignmentVersion } from './assignment-version.mjs'
import { messageReceipt } from './message-receipt.mjs'
import { prepareLookup, recordLookup } from './project-lookup.mjs'
import { guidanceLimit, toolResult } from './codex.mjs'
import { addChat } from './conversation.mjs'
import { writeQueue } from './queue-write.mjs'
import { id } from './store.mjs'
import { required } from './validation.mjs'

const conflict = () =>
  toolResult('This call ID belongs to different work. Check the thread before retrying.', false)

// A Codex tool call can be repeated on a different transport request ID.
// The logical operation survives reconnect, while transport IDs never do.
function signature(p, w, q) {
  const task = w.run.task && p.tasks.find((t) => t.id === w.run.task)
  const scope = task ? ['task', assignmentVersion(task)] : ['delivery', w.run.delivery]
  // Feedback can change the decision without editing the assignment. Each
  // review has a distinct ID even with identical feedback. Resume keeps it.
  if (task && q.tool === 'relay_decide') {
    const review = p.issues.find(
      (i) => i.task === task.id && i.kind === 'review' && i.closed && !i.acceptance,
    )
    if (review) scope.push('review', review.id)
  }
  const args = q.arguments ?? {}
  // Older servers hashed extra arguments even when only the finding was saved.
  if (q.tool === 'relay_note' && Object.hasOwn(args, 'suggestedGuidance')) scope.push('finding-guidance-v1')
  const fields = Object.keys(args)
    .sort()
    .map((key) => [key, args[key]])
  return createHash('sha256')
    .update(JSON.stringify([w.codex, q.tool, scope, fields]))
    .digest('hex')
}

function issueResponse(c, p, w, q, request) {
  const op = 'tool:' + w.id + ':' + q.callId
  const ticket = { op, signature: signature(p, w, q) }
  const prior = p.calls[op]
  if (prior) {
    if (prior.signature !== ticket.signature) return conflict()
    if (prior.response) {
      if (prior.claudeHandoff) return prior.run === w.run.key ? prior.response : conflict()
      const notes = p.notes.filter((n) => n.id === prior.note)
      const [note] = notes
      if (notes.length !== 1 || note.withdrawn || (note.revision ?? 1) !== prior.revision)
        return toolResult('The recorded note changed. Review the current project brief.', false)
      return prior.response
    }
    if (prior.run === w.run.key) {
      const issue = p.issues.find((i) => i.id === prior.issue && !i.closed)
      const live = issue && c.requests.get(issue.request)
      if (!live || live.issue !== issue || live.run !== w.run || live.w !== w || issue.op !== op)
        return conflict()
      c.requests.set(request, live)
      return
    }
    // Expired, unanswered decisions need fresh consent on a resumed turn.
    if (!p.issues.some((i) => i.id === prior.issue && i.closed === 'Expired')) return conflict()
  }

  const result = c.agent(p, w, q.tool, q.arguments, request, ticket)
  if (result === null) return
  return p.calls[op].response
}

export function requestContext(c, p, w, q, request) {
  let response, lookup, receipt
  try {
    // Recompute the current roster instead of persisting a full copy of it
    // and the brief for every request.
    if (q.tool === 'relay_team') response = toolResult(c.agent(p, w, q.tool, q.arguments, request))
    else if (q.tool === 'relay_receipt') {
      receipt = messageReceipt(p, w, q.arguments)
      response = toolResult(receipt)
    } else if (q.tool === 'relay_lookup') {
      lookup = prepareLookup(p, q.arguments)
      response = toolResult(lookup.value)
    } else if (!['relay_note', 'relay_decide'].includes(q.tool))
      response = toolResult('Unsupported Relay tool', false)
    else response = issueResponse(c, p, w, q, request)
  } catch (error) {
    response = toolResult(error.message, false)
  }
  if (!response) return
  try {
    const run = w.run
    c.client.answer(request, response)
    if (lookup && response.success) {
      const current = run?.turn === q.turnId && w.codex === q.threadId
      recordLookup(c, p, w, lookup, current ? run : undefined)
    }
    if (receipt)
      c.activity(
        p,
        w.id,
        'receipt',
        'Checked message status · ' +
          (receipt.issue ??
            (receipt.retryPending
              ? 'retry pending'
              : receipt.state === 'acted'
                ? 'acted on'
                : receipt.state)),
        receipt.id,
      )
    // An unsent response cannot qualify a replacement for delegation.
    if (q.tool === 'relay_team' && response.success) rememberDelegationScope(p, w.run)
  } catch (error) {
    // A closed transport after a successful write cannot undo the receipt.
    if (c.client.online && error.message !== 'Codex is offline') throw error
  }
}

export function saveFinding(c, p, w, a, ticket) {
  if (
    !a ||
    typeof a !== 'object' ||
    Array.isArray(a) ||
    Object.keys(a).some((key) => key !== 'text' && key !== 'suggestedGuidance')
  )
    throw new Error('Supply a finding and optional suggested guidance only.')
  const text = required(a.text, 'Finding')
  let suggestedGuidance
  if (Object.hasOwn(a, 'suggestedGuidance')) {
    // Imported text commands are part of a shareable task result and have no tool receipt.
    if (!ticket) throw new Error('Propose guidance only through the structured relay_note tool.')
    const value = a.suggestedGuidance
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > guidanceLimit ||
      value.includes('\0') ||
      !value.isWellFormed()
    )
      throw new Error(`Suggested guidance must be nonempty text of at most ${guidanceLimit} characters.`)
    suggestedGuidance = value.trim()
  }
  const at = Date.now()
  const worker = { ...w, chat: [...w.chat] }
  const note = {
    id: id(),
    worker: w.id,
    text,
    ...(suggestedGuidance && { suggestedGuidance }),
    at,
    revision: 1,
    source: addChat(worker, 'agent', text, id(), at),
    sourceAt: at,
    sourceRole: 'agent',
    sourceDigest: createHash('sha256').update(JSON.stringify(text)).digest('hex'),
  }
  const result = { id: note.id }
  // A failed tool call must not leave a finding in a future turn or
  // convert a retry into a false success. Publish all three rows together.
  return writeQueue(c, p, {}, (draft, log, onCommit) => {
    draft.workers = p.workers.map((row) => (row === w ? worker : row))
    draft.notes = [note, ...p.notes]
    if (ticket) {
      const receipt = {
        signature: ticket.signature,
        response: toolResult(result),
        note: note.id,
        revision: 1,
      }
      draft.calls = { ...p.calls, [ticket.op]: receipt }
      onCommit(() => {
        p.calls[ticket.op] = receipt
      })
    }
    log(w.id, 'note', 'Saved a finding', note.id, note.text)
    onCommit(() => {
      p.notes.unshift(note)
      w.chat = worker.chat
    })
    return result
  })
}
