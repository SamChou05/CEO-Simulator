import { inConversation } from './conversation-runtime.mjs'
import { confirmSandbox, noCheckout, sandboxOptions, toolEnabled } from './agent-modules.mjs'
import { bindClaude, registerTextWorker } from './providers/claude/dispatch.mjs'
import { realpathSync } from 'node:fs'
import { belongsTo } from './accounts/routing.mjs'
import { options, tools } from './codex.mjs'
import { codexPages } from './codex-pages.mjs'
import { conversation, receiptBatches, reconcileChat } from './conversation.mjs'
import { forkAtReply } from './fork-point.mjs'
import { dispatchBranches, verifyCheckout } from './git.mjs'
import { addSpecialist } from './specialist.mjs'
import { registerWorker, threadParent } from './profile-write.mjs'
import { saveDraft } from './runtime-writes.mjs'
import { owner } from './scheduling.mjs'
import { resumeThread } from './thread-activity.mjs'
import { checkout } from './turn-context.mjs'
import { check } from './validation.mjs'
import { checkThreadAccount, validateWorkerAccount, workerAccount, workerFields } from './worker-profiles.mjs'

export async function bindThread(c, p, w) {
  check(!p.noRepository || w.provider === 'claude' || noCheckout(w), 'This project has no repository.')
  const accountId = workerAccount(c, w)
  // A loaded Codex thread can outlive a branch switch or a removed checkout.
  const branches = noCheckout(w) || p.noRepository ? new Map() : dispatchBranches(p.cwd, checkout(p, w))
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
    if (w.provider !== 'claude' && c.loaded.has(w.codex)) return c.threadActivity.check(w.codex)
  }
  if (w.provider === 'claude') return bindClaude(c, p, w)
  const prior = c.threadActivity.marker(w.codex)
  const { cwd, model } = c.config(p, w)
  const config = noCheckout(w) ? { model } : { ...options(cwd), ...sandboxOptions(w), model }
  const connection = c.connectionFor(w)
  const { codex } = w
  const response = await inConversation(w, config, (config) =>
    codex
      ? resumeThread(c.client, codex, config)
      : c
          .transport(w)
          .rpc('thread/start', {
            ...config,
            dynamicTools: tools.filter((tool) => toolEnabled(w, tool.name)),
          }),
  )
  check(
    connection === c.connectionFor(w) &&
      accountId === workerAccount(c, w) &&
      codex === w.codex &&
      p.workers.includes(w),
    'The Codex connection changed while opening this thread.',
  )
  confirmSandbox(w, response)
  const { thread } = response
  check(
    thread?.id && (!w.codex || thread.id === w.codex),
    'Codex returned a different thread while reconnecting.',
  )
  checkThreadAccount(c, accountId, thread.id)
  if (!w.codex) check(!c.find(thread.id).w, 'Codex did not return a distinct thread.')
  c.threadActivity.confirm(thread, prior)
  c.planning.capture(thread.id, response)
  c.threadActivity.reportTier(thread.id, response)
  if (!w.codex) w.managedDelegation = true
  w.codex = thread.id
  c.loaded.add(w.codex)
  c.save(p)
}

export async function isolatedWorker(c, p, a, register) {
  check(!p.noRepository && p.cwd, 'A worktree requires a local repository.')
  const fields = workerFields(p, a, c.modelCatalog(a))
  const connection = c.connectionFor(a)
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
      if (!register && a.accountId)
        check(
          connection === c.connectionFor(a),
          'The Codex connection changed while preparing this checkout.',
        )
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
  threadParent(c, p, a)
  if (Object.hasOwn(a, 'specialistFor')) return addSpecialist(c, p, a, isolatedWorker)
  const accountId = validateWorkerAccount(c, p, a)
  const fields = { ...workerFields(p, a, c.modelCatalog({ accountId })), accountId }
  check(!c.preparing.get(p)?.has(fields.name.toLowerCase()), 'This worktree is already being prepared')
  check(!a.fork || !a.importId, 'Choose either fork or import')
  if (a.forkPoint !== undefined) return forkAtReply(c, p, a, fields)
  if (!noCheckout(fields) && !a.fork && !a.importId && !p.demo && (a.isolated ?? p.isolated))
    return (await isolatedWorker(c, p, a)).id
  let extra = {}
  if (a.fork) {
    const src = owner(p, a.fork)
    check(!src.archived, 'Restore the source thread first')
    const connection = c.connectionFor(src)
    const threadId = src.codex
    const current = () =>
      check(
        connection === c.connectionFor(src) &&
          p.workers.includes(src) &&
          src.codex === threadId &&
          !src.archived &&
          !c.archiving.has(src) &&
          validateWorkerAccount(c, p, a) === accountId,
        'The Codex connection changed while forking this thread.',
      )
    extra = { chat: structuredClone(src.chat), imported: src.imported, cwd: src.cwd, branch: src.branch }
    if (src.cwd) await verifyCheckout(src.cwd)
    current()
    if (threadId) {
      const response = await inConversation(
        src,
        noCheckout(src) ? {} : { ...options(checkout(p, src)), ...sandboxOptions(src) },
        (config) =>
          c.client.rpc('thread/fork', {
            threadId,
            ...config,
            model: c.config(p, fields).model,
            excludeTurns: true,
            deferGoalContinuation: true,
          }),
      )
      current()
      confirmSandbox(src, response)
      const { thread } = response
      check(thread?.id && !c.find(thread.id).w, 'Codex did not return a distinct thread.')
      checkThreadAccount(c, accountId, thread.id)
      c.threadActivity.confirm(thread)
      c.planning.capture(thread.id, response)
      c.threadActivity.reportTier(thread.id, response)
      extra.codex = thread.id
      if (src.managedDelegation) extra.managedDelegation = true
      await c.client.rpc('thread/name/set', { threadId: thread.id, name: a.name })
      current()
    }
  }
  if (a.importId) {
    const threadId = a.importId
    check(codexId(threadId), 'Choose a thread from the selected Codex account to import.')
    const { scoped, cwd, current } = threadScope(c, p, accountId)
    const available = () => {
      current()
      check(!c.find(threadId).w, 'This Codex thread has already been added')
    }
    available()
    const prior = c.threadActivity.marker(threadId)
    const { thread, threadId: returned } = await scoped.rpc('thread/read', { threadId, includeTurns: false })
    available()
    check(
      (returned === undefined || returned === threadId) &&
        thread?.id === threadId &&
        (thread.threadId === undefined || thread.threadId === threadId) &&
        !thread.archived &&
        sameCheckout(thread.cwd, cwd),
      'Thread is outside the current project',
    )
    c.threadActivity.confirm(thread, prior)
    const turns = await scoped.history(threadId)
    available()
    check(
      Array.isArray(turns) &&
        turns.every(
          (turn) =>
            turn &&
            (turn.cwd == null || turn.cwd === cwd) &&
            (turn.threadId === undefined || turn.threadId === threadId) &&
            Array.isArray(turn.items) &&
            turn.items.every((item) => item && (item.threadId === undefined || item.threadId === threadId)),
        ),
      'The conversation does not match the selected thread. Refresh and try again.',
    )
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
  if (worker.provider === 'claude') registerTextWorker(c, p, worker)
  if (a.fork && extra.codex) c.loaded.add(extra.codex)
  return worker.id
}

function sameCheckout(reported, cwd) {
  try {
    return typeof reported === 'string' && realpathSync(reported) === cwd
  } catch {
    return false
  }
}

// A slow read must not replace a newer refresh or the replies from a turn
// which both started and finished before history arrived.
const refreshes = new WeakMap()
export async function syncThread(c, p, w) {
  check(w.provider !== 'claude', 'Claude Code history sync is unavailable.')
  const accountId = workerAccount(c, w)
  const connection = c.connectionFor(w)
  const { chat, codex, archived } = w
  const length = chat.length
  const token = Symbol()
  refreshes.set(w, token)
  const turns = await c.client.history(codex)
  if (
    refreshes.get(w) !== token ||
    c.connectionFor(w) !== connection ||
    (w.accountId ?? 'default') !== accountId ||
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

// The app-server reports thread and turn timestamps in Unix seconds.
export function codexTime(seconds) {
  if (Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 8640000000000) return seconds * 1000
}

export const codexId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_.:-]{1,256}$/.test(id)

export function previewText(text, limit) {
  if (typeof text !== 'string') return ''
  return text
    .slice(0, limit)
    .toWellFormed()
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
}

// Keep reads pinned to the selected account for the entire operation. Other
// accounts can reconnect independently, even with identical native IDs.
export function threadScope(c, p, accountId = 'default') {
  check(!p.noRepository, 'Thread imports require a repository.')
  const account = { accountId }
  workerAccount(c, account)
  const { client } = c
  const connection = c.connectionFor(account)
  const scoped = c.transport(account)
  check(scoped.provider !== 'claude', 'Claude Code discovery is unavailable.')
  const { cwd } = p
  check(typeof cwd === 'string' && cwd.trim(), 'Open a repository to discover Codex threads.')
  function current() {
    check(
      client === c.client && connection === c.connectionFor(account),
      'Codex reconnected. Review available threads again.',
    )
    check(
      scoped.online !== false && scoped.signedIn !== false && (!client.forAccount || scoped.id === accountId),
      'Connect the selected Codex account to discover threads.',
    )
    check(
      p.cwd === cwd && !p.demo && c.projects.includes(p),
      'The checkout or connection changed. Review available threads again.',
    )
  }
  current()
  return { scoped, cwd, current }
}

export async function listThreads(c, p, accountId = 'default') {
  if (p.demo) return []
  const { scoped, cwd, current } = threadScope(c, p, accountId)
  const choices = new Map()
  const pages = codexPages(async (cursor) => {
    current()
    try {
      return await scoped.rpc('thread/list', {
        cwd,
        limit: 100,
        cursor,
        sourceKinds: ['cli', 'vscode', 'appServer', 'exec'],
        sortKey: 'updated_at',
        useStateDbOnly: true,
      })
    } catch {
      throw new Error('Could not read Codex threads. Check the connection and refresh.')
    }
  })
  for await (const rows of pages) {
    current()
    for (const row of rows) {
      if (
        row?.cwd !== cwd ||
        row.archived ||
        !codexId(row.id) ||
        (row.threadId != null && row.threadId !== row.id) ||
        choices.has(row.id) ||
        !belongsTo(c.client, row.id, accountId)
      )
        continue
      const updatedAt = codexTime(row.updatedAt)
      choices.set(row.id, {
        id: row.id,
        name: previewText(row.name, 160).replace(/\s+/g, ' '),
        preview: previewText(row.preview, 320),
        ...(updatedAt && { updatedAt }),
      })
    }
  }
  // A concurrent import may finish while a later page is still loading.
  current()
  return [...choices.values()].filter((choice) => !c.find(choice.id).w)
}
