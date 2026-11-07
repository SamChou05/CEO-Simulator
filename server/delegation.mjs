import { saveDraft } from './runtime-writes.mjs'
import { createHash } from 'node:crypto'
import { newTask } from './assignments.mjs'
import { toolResult } from './codex.mjs'
import { rememberChild } from './delegation-deps.mjs'
import { turnLead } from './delegation-policy.mjs'
import { schedule } from './scheduling.mjs'
import { id } from './store.mjs'
import { locationOf, short } from './turn-context.mjs'
import { check } from './validation.mjs'

// Previous releases stored responses without signatures or parent IDs.
// Recover only an identifiable child of this exact assignment. Ambiguity
// must never cause a new dispatch or confirm an unrelated operation.
function priorChild(p, parent, response, args) {
  let saved
  try {
    saved = JSON.parse(response.contentItems[0].text)
  } catch {
    return false
  }
  const child = p.tasks.find((t) => t.id === saved?.task && t.parent === parent)
  return (
    child &&
    saved.worker === args.to &&
    child.title === args.goal &&
    child.context === (args.context || '') &&
    child.files === (args.files || '') &&
    (!args.expected || child.expected === args.expected) &&
    child.deps.length === (args.after ? 1 : 0) &&
    child.deps[0] === args.after &&
    !!child.codeDeps?.length === !!args.requireCode
  )
}

// Isolated preparation and provider calls can outlive their request. A retry
// shares preparation only with the same operation on the same active run.
export async function requestDelegation(c, p, w, q, request, reply) {
  const run = w.run
  const denied = (why) => reply(toolResult(why, false))
  if (!turnLead(w) || !run.task || !q.callId)
    return denied('Only a lead authorized for this turn can delegate work.')
  const op = 'delegate:' + JSON.stringify([w.id, run.task, q.callId])
  const key = JSON.stringify([p.id, op])
  const args = q.arguments ?? {}
  // Older servers signed unknown fields but ignored them when creating
  // the child. Keep scalar signatures stable and distinguish list receipts.
  const list = args.deps !== undefined || args.codeDeps !== undefined
  const signature = createHash('sha256')
    .update(list ? 'prerequisites-v1:' : '')
    .update(
      JSON.stringify(
        Object.keys(args)
          .sort()
          .map((key) => [key, args[key]]),
      ),
    )
    .digest('hex')
  const conflict = 'This call ID was used for different work. Check the current team before retrying.'
  const saved = p.calls[op]
  if (saved && !c.pendingTools.has(key))
    return saved.signature === signature ? reply(saved.response) : denied(conflict)
  const prior = p.calls['tool:' + w.id + ':' + q.callId]
  if (prior)
    return args.route === undefined && !list && priorChild(p, run.task, prior, args)
      ? reply(prior)
      : denied(conflict)
  const pending = c.pendingTools.get(key)
  if (pending) {
    if (pending.run !== run || pending.signature !== signature || !pending.requests.size)
      return denied(conflict)
    pending.requests.add(request)
    return
  }

  const ticket = { run, op, signature, requests: new Set([request]) }
  c.pendingTools.set(key, ticket)
  let failure
  try {
    const result = c.agent(p, w, q.tool, args, request, ticket)
    if (result instanceof Promise) await result
  } catch (error) {
    failure = toolResult(error.message, false)
  } finally {
    c.pendingTools.delete(key)
  }
  // Prefer a committed receipt if notification failed after the write.
  if (w.run !== run) return
  const response = p.calls[op]?.response ?? failure
  for (const recipient of ticket.requests) reply(response, recipient)
}

// Registration, child assignment, activity and retry receipt form one write.
// Stage the queue before mutating existing worker or task objects.
export function commitDelegation(c, p, worker, fields, { run, fresh, ticket, from }) {
  const child = newTask(p, worker, { ...fields, parent: run.task })
  child.delegatedByLead = true
  // A queued child and its parent may both change owners before dispatch.
  // Preserve the actual pair even after the assignment event rolls off.
  child.delegationOrigin = { from, to: worker.id }
  const result = { task: child.id, worker: worker.name, checkout: locationOf(p, worker) }
  const events = []
  const log = (kind, text, ref, detail) =>
    events.push({ id: id(), at: child.at, worker: worker.id, kind, text, ref, detail })
  if (fresh) {
    log('worker', 'Joined the project', worker.id)
    if (worker.cwd) log('worker', 'Created isolated checkout ' + worker.branch, worker.id, worker.cwd)
  }
  log('task', 'Assigned “' + short(child.title) + '”', child.id)
  const next = {
    ...p,
    workers: fresh ? [...p.workers, worker] : p.workers,
    tasks: [...p.tasks, child],
    events: [...events].reverse().concat(p.events).slice(0, 200),
  }
  if (ticket) {
    check(ticket.requests.size, 'Codex already resolved this delegation request.')
    const receipt = { signature: ticket.signature, response: toolResult(result) }
    next.calls = { ...p.calls, [ticket.op]: receipt }
  }
  schedule(next, [child])
  saveDraft(c, p, next, events)
  if (fresh) p.workers.push(worker)
  p.tasks.push(child)
  p.events = next.events
  if (ticket) p.calls[ticket.op] = next.calls[ticket.op]
  rememberChild(run, child)
  c.changed()
  c.pump(p)
  return result
}
