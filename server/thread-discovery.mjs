import { isAbsolute, relative, resolve, sep } from 'node:path'
import { codexId, codexTime, listThreads, previewText } from './thread-lifecycle.mjs'
import { check } from './validation.mjs'

const fields = new Set(['type', 'project', 'key', 'threadId'])
const maxTurns = 3
const maxItems = 200
const maxFiles = 8
const unavailable = 'Could not preview this Codex thread. Refresh the thread list and try again.'

function fileLabel(cwd, path) {
  if (
    typeof path !== 'string' ||
    !path ||
    path.length > 4096 ||
    !path.isWellFormed() ||
    /[\p{Cc}\p{Cf}]/u.test(path) ||
    (sep === '/' && (path.includes('\\') || /^[a-z]:\//i.test(path)))
  )
    return
  const name = relative(cwd, resolve(cwd, path))
  if (name && name.length <= 240 && name !== '..' && !name.startsWith('..' + sep) && !isAbsolute(name))
    return name
}

function visible(item) {
  return (
    item &&
    !item.hidden &&
    !item.isHidden &&
    item.visible !== false &&
    item.visibility !== 'hidden' &&
    item.delivery == null &&
    item.error == null
  )
}

// The app-server returns a complete item stream. Project only human text
// and checkout-relative names, never patch bodies, tool data or raw errors.
function previewTurn(threadId, cwd, turn) {
  const { id, status, items } = turn
  const state = ['completed', 'failed', 'interrupted'].includes(status)
    ? status
    : status === 'inProgress'
      ? 'unfinished'
      : 'unknown'
  const at = codexTime(turn.startedAt) ?? codexTime(turn.completedAt)
  const full = Array.isArray(items) && (turn.itemsView == null || turn.itemsView === 'full')
  let truncated = !full || items.length > maxItems || !!turn.truncated
  const files = new Set()
  let prompt = '',
    reply = ''
  function excerpt(text, limit) {
    if (typeof text !== 'string') return ''
    if (text.length > limit) truncated = true
    return previewText(text, limit)
  }
  // Keep both the initial request and the last answer on a very long turn.
  if (full) {
    const rows =
      items.length > maxItems ? [...items.slice(0, maxItems / 2), ...items.slice(-maxItems / 2)] : items
    for (const item of rows) {
      if (!visible(item)) continue
      check(
        (item.threadId === undefined || item.threadId === threadId) &&
          (item.turnId === undefined || item.turnId === id),
        unavailable,
      )
      if (item.type === 'userMessage' && Array.isArray(item.content)) {
        if (item.content.length > maxItems) truncated = true
        for (const part of item.content.slice(0, maxItems)) {
          if (part?.type !== 'text' || !visible(part)) continue
          const text = excerpt(part.text, 600)
          if (text) prompt = excerpt(prompt ? prompt + '\n' + text : text, 600)
        }
      }
      if (
        item.type === 'agentMessage' &&
        (item.phase === 'final_answer' ||
          (item.phase == null && item === items.at(-1) && state === 'completed'))
      ) {
        if (reply) truncated = true
        reply = excerpt(item.text, 1200)
      }
      if (item.type === 'fileChange' && item.status === 'completed' && Array.isArray(item.changes)) {
        if (item.changes.length > maxItems) truncated = true
        for (const change of item.changes.slice(0, maxItems)) {
          const label = visible(change) && fileLabel(cwd, change.path)
          if (!label || (files.size === maxFiles && !files.has(label))) truncated = true
          else files.add(label)
        }
      }
    }
  }
  return {
    id,
    ...(at && { at }),
    status: state,
    ...(prompt && { prompt }),
    ...(reply && { reply }),
    files: [...files],
    truncated,
  }
}

export async function previewThread(c, p, a) {
  const { threadId } = a
  const { client, connection } = c
  const scoped = client.forAccount?.('default') ?? client
  const { cwd } = p
  function current() {
    check(
      c.client === client &&
        c.connection === connection &&
        scoped.online &&
        scoped.signedIn !== false &&
        c.projects.includes(p) &&
        !p.demo &&
        p.id === a.project &&
        p.cwd === cwd &&
        !c.find(threadId).w,
      unavailable,
    )
  }
  async function read(method, options) {
    current()
    const response = await scoped.rpc(method, { threadId, ...options })
    current()
    check(response.threadId === undefined || response.threadId === threadId, unavailable)
    return response
  }
  async function confirm() {
    const { thread } = await read('thread/read', { includeTurns: false })
    check(thread?.id === threadId && thread.cwd === cwd && !thread.archived, unavailable)
  }
  try {
    check(
      a.type === 'previewThread' &&
        Object.keys(a).every((k) => fields.has(k)) &&
        codexId(threadId) &&
        isAbsolute(cwd),
      unavailable,
    )
    current()
    const choices = await listThreads(c, p)
    current()
    check(
      choices.some((row) => row.id === threadId),
      unavailable,
    )
    await confirm()
    const page = await read('thread/turns/list', {
      itemsView: 'full',
      sortDirection: 'desc',
      limit: maxTurns,
    })
    check(Array.isArray(page.data), unavailable)
    const seen = new Set()
    const turns = page.data.slice(0, maxTurns).map((turn) => {
      check(
        codexId(turn?.id) &&
          !seen.has(turn.id) &&
          (turn.cwd == null || turn.cwd === cwd) &&
          (turn.threadId === undefined || turn.threadId === threadId),
        unavailable,
      )
      seen.add(turn.id)
      return previewTurn(threadId, cwd, turn)
    })
    await confirm()
    current()
    return {
      id: threadId,
      observedAt: Date.now(),
      turns,
      truncated: !!page.truncated || page.nextCursor != null || page.data.length > maxTurns,
    }
  } catch {
    // Protocol errors can contain filesystem paths or conversation contents.
    throw new Error(unavailable)
  }
}
