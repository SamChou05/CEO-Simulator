import { isAbsolute } from 'node:path'
import { identifier, matchesItem, matchesThread } from './identity.mjs'
import { visibleItem } from '../turn-output.mjs'
import { batchIntro } from '../conversation.mjs'

const maxTurns = 25
const maxItems = 40
const maxReply = 32_768
const incomplete = 'Codex history is incomplete or ambiguous. Inspect the original thread in Codex.'
const changed = 'The original thread or its latest turn changed. Check the turn again.'

// Only these local messages can be surfaced to the user. RPC failures may
// contain transcript text, provider credentials or private checkout paths.
export class RecoveryHistoryError extends Error {}

function requireHistory(ok, message = incomplete) {
  if (!ok) throw new RecoveryHistoryError(message)
}

async function read(client, method, params) {
  const unavailable = 'Could not read Codex history. Reconnect and check the turn again.'
  requireHistory(client?.online === true && client.signedIn !== false, unavailable)
  try {
    const response = await client.rpc(method, params)
    requireHistory(client.online && client.signedIn !== false)
    requireHistory(matchesThread(response, params.threadId))
    return response
  } catch {
    throw new RecoveryHistoryError(unavailable)
  }
}

async function threadState(client, threadId, cwd) {
  const response = await read(client, 'thread/read', { threadId, includeTurns: false })
  const thread = response?.thread
  requireHistory(thread?.id === threadId && matchesThread(thread, threadId) && thread.cwd === cwd, changed)
  const { type, activeFlags } = thread.status ?? {}
  // After a restart Codex can read a completed turn without loading the thread.
  // Never resume a thread just to inspect it.
  requireHistory(
    (type === 'idle' || type === 'notLoaded') &&
      (activeFlags === undefined || (Array.isArray(activeFlags) && !activeFlags.length)),
    'Codex reports activity or an unknown thread state. Check again when the thread is idle.',
  )
  return type
}

// Requests start at the newest entry. A backwards cursor is not older history.
function singlePage(page, limit, itemOf) {
  requireHistory(
    Array.isArray(page?.data) && page.data.length <= limit && page.nextCursor == null && !page.truncated,
  )
  const ids = new Set()
  return page.data.map((row) => {
    const item = itemOf(row)
    requireHistory(identifier(item?.id) && !ids.has(item.id))
    ids.add(item.id)
    return item
  })
}

async function latestTurn(client, threadId, turnId, previousTurn) {
  const page = await read(client, 'thread/turns/list', {
    threadId,
    sortDirection: 'desc',
    itemsView: 'notLoaded',
    limit: maxTurns,
  })
  const [turn, ...older] = singlePage(page, maxTurns, (row) => {
    requireHistory(matchesThread(row, threadId), changed)
    return row
  })
  requireHistory(older.every((row) => ['completed', 'failed', 'interrupted'].includes(row.status)))
  requireHistory(turn?.id === turnId, changed)
  if (previousTurn !== undefined)
    requireHistory(
      older[0]?.id === previousTurn && older[0].status === 'completed' && older[0].error == null,
      changed,
    )
  requireHistory(turn.itemsView === undefined || turn.itemsView === 'notLoaded')
  requireHistory(turn.items === undefined || (Array.isArray(turn.items) && !turn.items.length))
  requireHistory(
    turn.status === 'completed' && turn.error == null,
    'Codex did not confirm successful completion of the original turn.',
  )
  const times = [turn.startedAt, turn.completedAt, turn.durationMs]
  requireHistory(times.every((n) => n === undefined || (Number.isSafeInteger(n) && n >= 0)))
  requireHistory(!(turn.startedAt > turn.completedAt))
  return JSON.stringify(times)
}

function answerFrom(page, thread, turn, attempt, prompt) {
  requireHistory(page?.turnId === undefined || page.turnId === turn)
  const items = singlePage(page, maxItems, (row) => {
    const item = row?.item
    requireHistory(matchesItem(row, thread, turn))
    requireHistory(item?.error == null && (item?.status === undefined || item.status === 'completed'))
    return item
  })
  const first = items.at(-1)
  requireHistory(
    first?.type === 'userMessage' &&
      visibleItem(first) &&
      first.clientId === attempt &&
      Array.isArray(first.content) &&
      first.content.length === 1 &&
      first.content[0]?.type === 'text' &&
      first.content[0].text === prompt &&
      !prompt.startsWith(batchIntro) &&
      !/^Relay (?:message|question|handoff) from /.test(prompt),
    'The original input does not match this assignment and attempt.',
  )
  const final = items[0]
  requireHistory(
    final.type === 'agentMessage' &&
      final.id !== attempt &&
      final.phase === 'final_answer' &&
      visibleItem(final),
    'Codex did not record a final answer for this turn.',
  )
  const reply = final.text
  requireHistory(
    typeof reply === 'string' &&
      reply.length <= maxReply &&
      reply.isWellFormed() &&
      reply.trim() &&
      reply.trim() !== 'Turn completed.' &&
      !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}]|RELAY_/u.test(reply),
    'The final answer is empty, too long or contains controls that prevent safe review.',
  )
  // Every intermediate item must be understood. In particular, a second
  // prompt, another final answer, an approval or a peer tool is not eligible.
  for (const item of items.slice(1, -1)) {
    requireHistory(
      item.type === 'reasoning' ||
        (item.type === 'agentMessage' &&
          item.phase === 'commentary' &&
          item.delivery == null &&
          typeof item.text === 'string' &&
          !item.text.includes('RELAY_')) ||
        (item.type === 'commandExecution' && item.status === 'completed' && item.exitCode === 0),
      'This turn has extra input, tools or other activity that requires manual review.',
    )
  }
  return { item: final.id, reply, input: first.id }
}

async function readAnswer(client, thread, { turn, attempt, prompt }) {
  const page = await read(client, 'thread/items/list', {
    threadId: thread,
    turnId: turn,
    sortDirection: 'desc',
    limit: maxItems,
  })
  return answerFrom(page, thread, turn, attempt, prompt)
}

export async function readOriginalAnswer(client, scope) {
  const { thread, turn, attempt, cwd, prompt, previous } = scope ?? {}
  requireHistory(
    [thread, turn, attempt].every(identifier) &&
      typeof cwd === 'string' &&
      isAbsolute(cwd) &&
      typeof prompt === 'string' &&
      prompt.trim(),
  )
  const state = await threadState(client, thread, cwd)
  const timing = await latestTurn(client, thread, turn, previous?.turn)
  const answer = await readAnswer(client, thread, scope)
  if (previous) {
    // Some clients report an edit or steer only in the completed turn.
    // Check both full transcripts, even when the checkout is clean again.
    const prior = await readAnswer(client, thread, previous)
    requireHistory(
      prior.reply === previous.reply &&
        new Set([prior.input, prior.item, answer.input, answer.item]).size === 4,
      changed,
    )
    answer.previous = { item: prior.item, input: prior.input }
  }
  requireHistory((await latestTurn(client, thread, turn, previous?.turn)) === timing, changed)
  requireHistory((await threadState(client, thread, cwd)) === state, changed)
  // Bind the original input item and turn timing across preview and commit.
  // These extra identifiers stay internal to the review signature.
  return { ...answer, timing, threadState: state }
}
