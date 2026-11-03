// Claude's only supported notifications are local text-turn receipts.
// Never treat an event carrying an RPC ID as a server request, or allow a
// nested command/approval to ride along on an otherwise valid completion.
function exact(row, keys) {
  return (
    row &&
    Object.getPrototypeOf(row) === Object.prototype &&
    Reflect.ownKeys(row).length === keys.length &&
    keys.every((key) => Object.hasOwn(row, key))
  )
}

const localId = (value) =>
  typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,256}$/.test(value) && !value.startsWith('acct:')

function finalMessage(item) {
  return (
    exact(item, ['id', 'type', 'phase', 'text']) &&
    localId(item.id) &&
    item.type === 'agentMessage' &&
    item.phase === 'final_answer' &&
    typeof item.text === 'string' &&
    item.text.length <= 262144 &&
    !!item.text.trim()
  )
}

export function claudeEvent(packet) {
  if (!exact(packet, ['method', 'params'])) return false
  const { method, params } = packet
  if (!localId(params?.threadId)) return false
  if (method === 'thread/tokenUsage/updated') {
    const usage = params.tokenUsage
    return (
      exact(params, ['threadId', 'turnId', 'tokenUsage']) &&
      localId(params.turnId) &&
      exact(usage, ['total', 'last']) &&
      [usage.total, usage.last].every(
        (row) => exact(row, ['totalTokens']) && Number.isSafeInteger(row.totalTokens) && row.totalTokens >= 0,
      ) &&
      usage.last.totalTokens <= usage.total.totalTokens
    )
  }
  if (method === 'item/completed')
    return (
      exact(params, ['threadId', 'turnId', 'item']) && localId(params.turnId) && finalMessage(params.item)
    )
  if (!exact(params, ['threadId', 'turn'])) return false
  const { turn } = params
  if (!localId(turn?.id) || !Array.isArray(turn.items)) return false
  const keys = ['id', 'status', 'items']
  if (method === 'turn/started')
    return exact(turn, keys) && turn.status === 'inProgress' && !turn.items.length
  if (method !== 'turn/completed') return false
  if (turn.status === 'completed')
    return exact(turn, keys) && turn.items.length === 1 && finalMessage(turn.items[0])
  return (
    exact(turn, [...keys, 'error']) &&
    ['interrupted', 'failed'].includes(turn.status) &&
    !turn.items.length &&
    exact(turn.error, ['code', 'message']) &&
    typeof turn.error.code === 'string' &&
    /^[A-Z_]{1,40}$/.test(turn.error.code) &&
    typeof turn.error.message === 'string' &&
    turn.error.message.length <= 256
  )
}
