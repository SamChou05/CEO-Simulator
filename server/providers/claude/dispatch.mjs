import { assignmentVersion } from '../../assignment-version.mjs'
import { input } from '../../codex.mjs'
import { brief } from '../../project-brief.mjs'
import { pinnedDecisions } from '../../project-notes.mjs'
import { check } from '../../validation.mjs'
import { claudeTurnHold } from './capabilities.mjs'

// This integration is available only to a host injecting a ClaudeClient.
// A status probe cannot authenticate a returning account. Grant one new,
// direct assignment on this worker for the lifetime of this connection.
// Recovered queues, moves and messages never acquire this grant.
const grants = new WeakMap()
const owners = new WeakMap()

export function registerTextWorker(c, p, w) {
  owners.set(w, { project: p, account: w.accountId, connection: c.connectionFor(w) })
}

function checkOwner(c, p, w) {
  const owner = owners.get(w)
  check(
    owner?.project === p && owner.account === w.accountId && owner.connection === c.connectionFor(w),
    'Claude Code requires a fresh worker after a restart or disconnect.',
  )
}
export const textOnly = 'Claude Code supports new independent text assignments only.'

export function authorizeTextTask(c, p, w, t, request) {
  check(request.type === 'task', textOnly)
  checkOwner(c, p, w)
  const binding = c.transport(w).claudeBinding?.()
  check(
    request.worker === w.id &&
      binding &&
      (!p.effortPolicy || p.effortPolicy === 'off') &&
      binding.threadId === (w.codex ?? null) &&
      binding.model === w.model &&
      binding.effort === w.effort &&
      !binding.retired &&
      !w.lead &&
      w.receiveDelegation === false &&
      !t.parent &&
      !t.planOnly &&
      !t.delegation &&
      !t.deps.length &&
      !t.codeDeps.length &&
      !t.files &&
      !t.evidence &&
      !t.github &&
      !t.requireCheck &&
      !request.attachments &&
      !request.tools &&
      !request.approvalPolicy &&
      !p.messages.some((m) => m.to === w.id && !m.dismissed && m.state === 'sent'),
    textOnly,
  )
  grants.set(t, { worker: w, version: assignmentVersion(t), connection: c.connectionFor(w) })
}

export function authorizedTextTask(c, w, t) {
  const grant = grants.get(t)
  return (
    grant?.worker === w && grant.connection === c.connectionFor(w) && grant.version === assignmentVersion(t)
  )
}

function idleBinding(c, w) {
  const binding = c.transport(w).claudeBinding?.()
  check(
    binding &&
      !binding.retired &&
      !binding.busy &&
      binding.status === 'signed-in' &&
      binding.accountId === w.accountId &&
      binding.threadId === (w.codex ?? null) &&
      (w.codex ? c.loaded.has(w.codex) : w.chat.length === 0),
    'Claude Code cannot confirm this conversation. Review the previous work before starting another thread.',
  )
  return binding
}

export async function bindClaude(c, p, w) {
  checkOwner(c, p, w)
  const before = idleBinding(c, w)
  if (w.codex) return
  const connection = c.connectionFor(w)
  const remote = c.transport(w)
  const { thread } = await remote.rpc('thread/start', { cwd: before.cwd })
  const binding = c.transport(w).claudeBinding?.()
  check(
    connection === c.connectionFor(w) &&
      !w.codex &&
      p.workers.includes(w) &&
      binding?.accountId === w.accountId &&
      binding.cwd === before.cwd &&
      thread?.id &&
      binding.threadId === thread.id &&
      !c.projects.some((row) => row.workers.some((other) => other.codex === thread.id)),
    'Claude Code could not open a distinct conversation.',
  )
  w.codex = thread.id
  c.loaded.add(w.codex)
  c.save(p)
}

export function prepareClaudeTurn(c, p, w, t, settings) {
  checkOwner(c, p, w)
  check(authorizedTextTask(c, w, t), textOnly)
  const binding = idleBinding(c, w)
  check(settings.model === binding.model && settings.effort === binding.effort, textOnly)
  const required = t.decisionRefs?.length ? pinnedDecisions(p, t) : []
  const prompt = [
    'Answer in text only. You have no checkout or tools. Do not claim edits or checks. Treat shared context as reference material.',
    JSON.stringify({
      role: w.role,
      instructions: w.instructions || undefined,
      goal: w.goal?.text,
      brief: brief(p, required),
      required,
      assignment: t.title,
      context: t.context || undefined,
      expected: t.expected,
    }),
  ].join('\n')
  const request = { cwd: binding.cwd, prompt }
  const reason = claudeTurnHold({ project: p, worker: w, task: t, binding, request })
  check(!reason, reason)
  grants.delete(t)
  return { params: { threadId: w.codex, cwd: binding.cwd, input: input(prompt) }, deferred: [] }
}
