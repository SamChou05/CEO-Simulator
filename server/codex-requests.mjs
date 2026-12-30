import { noCheckout, toolEnabled } from './agent-modules.mjs'
import { permissionRequest } from './codex-approvals.mjs'
import { traceApproval } from './coding-trace.mjs'
import { toolResult } from './codex.mjs'
import { requestContext } from './context-tools.mjs'
import { requestDelegation } from './delegation.mjs'
import { peerKey, requestPeer } from './peer-command.mjs'
import { checkout } from './turn-context.mjs'
import { isChildReview } from './scheduling.mjs'

export const reviewDenied = 'Finish reviewing delegated results without delegating more work.'
const reviewing = (p, w) => isChildReview(p, w.run?.task && p.tasks.find((t) => t.id === w.run.task))

const text = (v) => typeof v === 'string' && !!v.trim()
const optional = (v) => v == null || typeof v === 'string'

function validQuestions(questions) {
  if (!Array.isArray(questions) || !questions.length) return false
  const ids = new Set()
  for (const q of questions) {
    if (!text(q?.id) || ids.has(q.id) || !text(q.question) || !optional(q.header)) return false
    ids.add(q.id)
    if (q.options == null) continue
    if (!Array.isArray(q.options)) return false
    const labels = new Set()
    for (const option of q.options) {
      if (!text(option?.label) || labels.has(option.label.trim()) || !optional(option.description))
        return false
      labels.add(option.label.trim())
    }
  }
  return true
}

export async function handleCodexRequest(c, { method, id: request, params: q }) {
  const { p, w } = c.find(q?.threadId)
  if (w?.provider === 'claude') return
  // The pipe can close before the offline notification. Losing a delegation
  // reply doesn't roll back its durable child or authorize another dispatch.
  let disconnected = false
  const deliver = (write) => {
    if (disconnected) return
    try {
      return write()
    } catch (error) {
      if (error?.code === 'CODEX_HOME_CHANGED') disconnected = true
      else if (method !== 'item/tool/call' || error?.message !== 'Codex is offline') throw error
    }
  }
  const respond = (result, id = request) => deliver(() => c.client.answer(id, result))
  const reject = (message) => deliver(() => c.client.send({ id: request, error: { code: -32601, message } }))
  if (c.requests.has(request)) return
  if (method === 'mcpServer/elicitation/request')
    return respond({ action: 'decline', content: null, _meta: null })
  if (!w?.run?.turn || w.run.finishing || w.run.turn !== q.turnId) return reject('No matching active turn')
  // A late question could otherwise lose its assignment and wake a cancelled worker.
  if (w.run.stop || w.run.planningFailure) return reject('This turn is stopping.')
  if (w.run.planning) {
    // Check before consulting the tool call cache. An earlier turn may
    // have been authorized to mutate state or request wider permissions.
    if (method !== 'item/tool/call') return reject('Planning cannot request input or additional permissions.')
    if (q.tool !== 'relay_team')
      return respond(toolResult('Only relay_team is available during planning.', false))
  }
  if (method === 'item/tool/call') {
    if (!toolEnabled(w, q.tool)) return respond(toolResult('This tool is disabled for this agent.', false))
    if (q.tool === 'relay_send') c.questionTurns.explicitReply(w.run, q.arguments?.replyTo)
    if (q.tool === 'relay_team') return requestContext(c, p, w, q, request)
    if (typeof q.callId !== 'string' || !q.callId.trim())
      return respond(toolResult('Missing tool call ID.', false))
    const delegate = 'delegate:' + JSON.stringify([w.id, w.run.task, q.callId])
    if (
      q.tool !== 'relay_delegate' &&
      (p.calls[delegate] || c.pendingTools.has(JSON.stringify([p.id, delegate])))
    )
      return respond(toolResult('A delegation already used this call ID.', false))
    if (q.tool === 'relay_send' || q.tool === 'relay_ack') return requestPeer(c, p, w, q, request)
    if (p.calls[peerKey(w, q.callId)])
      return respond(toolResult('Another peer command already used this call ID.', false))
    if (q.tool === 'relay_delegate') {
      if (reviewing(p, w)) return respond(toolResult(reviewDenied, false))
      return requestDelegation(c, p, w, q, request, respond)
    }
    return requestContext(c, p, w, q, request)
  }
  if (method === 'item/tool/requestUserInput') {
    if (!validQuestions(q.questions)) return reject('Invalid question or answer choices.')
    if (q.questions.some((x) => x.isSecret != null && x.isSecret !== false))
      return reject('Do not enter secrets in Relay.')
    return c.ask(p, w, {
      method,
      request,
      kind: 'input',
      title: q.questions[0].question,
      questions: q.questions,
    })
  }
  if (noCheckout(w) || w.modules?.sandbox === 'read-only')
    return reject('This agent has a pinned read-only sandbox.')
  const permission = permissionRequest(c, w, method, q)
  if (!permission) return reject('Request unavailable in Relay')
  const requestActor = { project: p.name, name: w.name, role: w.role ?? '', checkout: checkout(p, w) }
  c.ask(p, w, { method, request, kind: 'permission', requestActor, ...permission })
  const live = c.requests.get(request)
  if (method === 'item/commandExecution/requestApproval')
    Object.assign(live, { commandItem: q.itemId, commandKind: q.kind })
  if (method === 'item/fileChange/requestApproval') live.fileItem = q.itemId
  traceApproval(live, 'approval.requested')
}
