import { realpathSync } from 'node:fs'
import { options, tools } from './codex.mjs'
import { codexPages } from './codex-pages.mjs'
import { conversation, receiptBatches, reconcileChat } from './conversation.mjs'
import { forkAtReply } from './fork-point.mjs'
import { dispatchBranches, verifyCheckout } from './git.mjs'
import { registerWorker } from './profile-write.mjs'
import { saveDraft } from './runtime-writes.mjs'
import { owner } from './scheduling.mjs'
import { resumeThread } from './thread-activity.mjs'
import { checkout } from './turn-context.mjs'
import { check } from './validation.mjs'
import { workerFields } from './worker-profiles.mjs'

export async function bindThread(c, p, w) {
  // A loaded Codex thread can outlive a branch switch or a removed checkout.
  const branches = dispatchBranches(p.cwd, checkout(p, w))
  let changed = false
  for (const location of [p, ...p.workers]) {
    const branch = branches.get(location.cwd)
    if (!branch || location.branch === branch) continue
    location.branch = branch
    changed = true
  }
  if (changed) c.save(p)
  if (w.codex) {
    check(
      !c.projects.some((row) => row.workers.some((other) => other !== w && other.codex === w.codex)),
      'This Codex thread belongs to multiple agents. Choose a different thread before retrying.',
    )
    if (c.loaded.has(w.codex)) return c.threadActivity.check(w.codex)
  }
  const prior = c.threadActivity.marker(w.codex)
  const { cwd, model } = c.config(p, w)
  const config = { ...options(cwd), model }
  const connection = c.connection
  const response = w.codex
    ? await resumeThread(c.client, w.codex, config)
    : await c.client.rpc('thread/start', { ...config, dynamicTools: tools })
  check(connection === c.connection, 'The Codex connection changed while opening this thread.')
  const { thread } = response
  check(
    thread?.id && (!w.codex || thread.id === w.codex),
    'Codex returned a different thread while reconnecting.',
  )
  if (!w.codex) check(!c.find(thread.id).w, 'Codex did not return a distinct thread.')
  c.threadActivity.confirm(thread, prior)
  c.planning.capture(thread.id, response)
  if (!w.codex) w.managedDelegation = true
  w.codex = thread.id
  c.loaded.add(w.codex)
  c.save(p)
}

export async function isolatedWorker(c, p, a, register) {
  const fields = workerFields(p, a, c.modelCatalog())
  const pending = c.preparing.get(p) || new Set()
  c.preparing.set(p, pending)
  const name = fields.name.toLowerCase()
  check(!pending.has(name), 'This worktree is already being prepared')
  pending.add(name)
  try {
    const worktree = await c.prepareWorktree(p.cwd, fields.name, c.worktreeRoot)
    // Recheck before registering or logging a worker. Keep registration and
    // delegation synchronous so another turn cannot intervene.
    try {
      return register ? register(worktree) : registerWorker(c, p, a, worktree, true)
    } catch (error) {
      if (p.workers.some((w) => w.cwd === worktree.cwd)) throw error
      // Git already created the checkout. Keep its location in project
      // activity only, with no task or thread link and no tool disclosure.
      c.activity(
        p,
        null,
        'warning',
        'Isolated worktree left unassigned on branch ' + worktree.branch,
        undefined,
        worktree.cwd,
      )
      throw error
    }
  } finally {
    pending.delete(name)
    if (!pending.size) c.preparing.delete(p)
  }
}

export async function addWorker(c, p, a) {
  const fields = workerFields(p, a, c.modelCatalog())
  check(!c.preparing.get(p)?.has(fields.name.toLowerCase()), 'This worktree is already being prepared')
  check(!a.fork || !a.importId, 'Choose either fork or import')
  if (a.forkPoint !== undefined) return forkAtReply(c, p, a, fields)
  if (!a.fork && !a.importId && !p.demo && (a.isolated ?? p.isolated))
    return (await isolatedWorker(c, p, a)).id
  let extra = {}
  if (a.fork) {
    const src = owner(p, a.fork)
    check(!src.archived, 'Restore the source thread first')
    extra = { chat: structuredClone(src.chat), imported: src.imported, cwd: src.cwd, branch: src.branch }
    if (src.cwd) await verifyCheckout(src.cwd)
    if (src.codex) {
      const connection = c.connection
      const response = await c.client.rpc('thread/fork', {
        threadId: src.codex,
        ...options(checkout(p, src)),
        model: c.config(p, fields).model,
        excludeTurns: true,
        deferGoalContinuation: true,
      })
      check(connection === c.connection, 'The Codex connection changed while forking this thread.')
      const { thread } = response
      check(thread?.id && !c.find(thread.id).w, 'Codex did not return a distinct thread.')
      c.threadActivity.confirm(thread)
      c.planning.capture(thread.id, response)
      extra.codex = thread.id
      if (src.managedDelegation) extra.managedDelegation = true
      await c.client.rpc('thread/name/set', { threadId: thread.id, name: a.name })
      check(connection === c.connection, 'The Codex connection changed while forking this thread.')
    }
  }
  if (a.importId) {
    check(!p.demo, 'Open a local repository to import threads')
    check(!c.find(a.importId).w, 'This Codex thread has already been added')
    const connection = c.connection
    const prior = c.threadActivity.marker(a.importId)
    const { thread } = await c.client.rpc('thread/read', { threadId: a.importId, includeTurns: false })
    check(
      thread.id === a.importId && realpathSync(thread.cwd) === p.cwd,
      'Thread is outside the current project',
    )
    check(connection === c.connection, 'Codex reconnected. Review available threads again.')
    c.threadActivity.confirm(thread, prior)
    const turns = await c.client.history(thread.id)
    check(connection === c.connection, 'Codex reconnected. Review available threads again.')
    // A notLoaded thread may have stale crash history. The next bind must
    // still acquire the writer lock and check the actual resumed status.
    if (thread.status?.type !== 'notLoaded') c.threadActivity.history(thread.id, turns)
    extra = { codex: thread.id, imported: true, chat: conversation(turns) }
  }
  if (extra.codex) {
    // Another import may have claimed the thread while awaiting history or naming a fork.
    check(!c.find(extra.codex).w, 'This Codex thread has already been added')
    c.threadActivity.check(extra.codex)
  }
  const worker = registerWorker(c, p, a, extra)
  if (a.fork && extra.codex) c.loaded.add(extra.codex)
  return worker.id
}

// A slow read must not replace a newer refresh or the replies from a turn
// which both started and finished before history arrived.
const refreshes = new WeakMap()
export async function syncThread(c, p, w) {
  const { connection } = c
  const { chat, codex, archived } = w
  const length = chat.length
  const token = Symbol()
  refreshes.set(w, token)
  const turns = await c.client.history(codex)
  if (
    refreshes.get(w) !== token ||
    c.connection !== connection ||
    w.codex !== codex ||
    w.archived !== archived ||
    w.run ||
    chat !== w.chat ||
    chat.length !== length ||
    !p.workers.includes(w)
  )
    return
  if (c.loaded.has(codex)) c.threadActivity.history(codex, turns)
  const messages = conversation(turns, receiptBatches(p, w))
  if (!messages.length) return
  const next = reconcileChat(p, w, messages)
  const workers = p.workers.map((x) => (x === w ? { ...x, chat: next } : x))
  saveDraft(c, p, { ...p, workers })
  w.chat = next
  c.changed()
}

export async function listThreads(c, p) {
  if (p.demo) return []
  const connection = c.connection
  const choices = new Map()
  const pages = codexPages((cursor) =>
    c.client.rpc('thread/list', {
      cwd: p.cwd,
      limit: 100,
      cursor,
      sourceKinds: ['cli', 'vscode', 'appServer', 'exec'],
      sortKey: 'updated_at',
      useStateDbOnly: true,
    }),
  )
  for await (const rows of pages) {
    check(connection === c.connection, 'Codex reconnected. Review available threads again.')
    for (const row of rows) {
      if (row.cwd === p.cwd && row.id && !choices.has(row.id))
        choices.set(row.id, { id: row.id, name: row.name || '', preview: row.preview || '' })
    }
  }
  // A concurrent import may finish while a later page is still loading.
  return [...choices.values()].filter((choice) => !c.find(choice.id).w)
}
