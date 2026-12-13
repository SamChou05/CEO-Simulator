import { visibleItem } from '../turn-output.mjs'
import { identifier, matchesThread } from './identity.mjs'

export const maxItems = 40

export function assignmentMessage(item, attempt, prompt) {
  return (
    item?.type === 'userMessage' &&
    visibleItem(item) &&
    item.clientId === attempt &&
    Array.isArray(item.content) &&
    item.content.length === 1 &&
    item.content[0]?.type === 'text' &&
    item.content[0].text === prompt
  )
}

export function finalMessage(item, attempt) {
  return (
    item.type === 'agentMessage' && item.id !== attempt && item.phase === 'final_answer' && visibleItem(item)
  )
}

export function allowedIntermediate(item) {
  return (
    item.type === 'reasoning' ||
    (item.type === 'agentMessage' &&
      item.phase === 'commentary' &&
      item.delivery == null &&
      typeof item.text === 'string' &&
      !item.text.includes('RELAY_')) ||
    (item.type === 'commandExecution' && item.status === 'completed' && item.exitCode === 0)
  )
}

// Streams and turn summaries can each omit items. Neither can erase a
// conflict seen in the other. Deduplicate item IDs within this run only.
const watching = new WeakMap()

function compatible(state, run, item, completed) {
  const key = item?.id
  if (
    !identifier(key) ||
    !matchesThread(item, state.thread) ||
    (item.turnId !== undefined && item.turnId !== run.turn) ||
    item.error != null ||
    (item.status !== undefined &&
      item.status !== 'completed' &&
      (completed || item.status !== 'inProgress')) ||
    (state.items.has(key) && state.items.get(key) !== item.type)
  )
    return false
  state.items.set(key, item.type)
  if (state.items.size > maxItems) return false
  if (item.type === 'userMessage') {
    state.input ??= key
    return state.input === key && assignmentMessage(item, run.key, state.prompt)
  }
  if (finalMessage(item, run.key)) {
    state.answer ??= key
    return state.answer === key
  }
  // Started items can lack an exit code or text, but explicit tool
  // delivery already disqualifies an agent message.
  if (!completed && item.type === 'commandExecution') return true
  if (!completed && item.type === 'agentMessage') return visibleItem(item)
  return allowedIntermediate(item)
}

// Begin only after turn/start confirms the ID. Keep the actual submitted
// prompt (including feedback or a move note) out of the saved observation.
export function watchRecovery(run, attempt, prompt, turn) {
  if (!attempt.recovery) return
  watching.set(run, { attempt, thread: attempt.recovery.thread, prompt, items: new Map() })
  // The ordinary dispatch receipt will persist this initial observation.
  observeRecoveryTurn(run, turn, false)
}

// Save the first conflict once, separately from the dispatch binding used
// to check a lost start on a later move. Never retain a conflicting payload.
function conflict(run, state) {
  watching.delete(run)
  state.attempt.recoveryConflict = true
  return true
}

export function observeRecoveryTurn(run, turn, completed = true) {
  const state = watching.get(run)
  if (!state || turn.id !== run.turn) return
  if (
    !matchesThread(turn, state.thread) ||
    turn.truncated ||
    (turn.status === 'completed' && turn.error != null)
  )
    return conflict(run, state)
  if (!Array.isArray(turn.items)) return
  const seen = new Set()
  for (const item of turn.items) {
    if (seen.has(item?.id) || !compatible(state, run, item, completed)) return conflict(run, state)
    seen.add(item.id)
  }
}

export function observeRecoveryEvent(run, method, params) {
  const state = watching.get(run)
  if (!state || params.threadId !== state.thread) return
  if (method === 'turn/started' && params.turn) return observeRecoveryTurn(run, params.turn, false)
  if (params.turnId !== run.turn) return
  if (method === 'item/fileChange/patchUpdated' || (method === 'turn/diff/updated' && params.diff))
    return conflict(run, state)
  if (
    (method === 'item/started' || method === 'item/completed') &&
    !compatible(state, run, params.item, method === 'item/completed')
  )
    return conflict(run, state)
}
