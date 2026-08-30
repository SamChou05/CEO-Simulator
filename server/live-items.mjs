// Item IDs are scoped to the confirmed run object. Nothing here belongs in
// SQLite: losing contact with a turn also ends the observation.
const states = new WeakMap()
const maxItems = 4096

function category(item) {
  switch (item.type) {
    case 'commandExecution':
      return 'command'
    case 'fileChange':
      return 'file'
    case 'webSearch':
      return 'search'
    case 'mcpToolCall':
      return 'tool'
    case 'dynamicToolCall':
      if (['relay_send', 'relay_ack'].includes(item.tool)) return 'message'
      if (['relay_team', 'relay_lookup', 'relay_receipt'].includes(item.tool)) return 'lookup'
      return 'tool'
  }
}

// Keep completed IDs until the turn ends, so replay and out-of-order
// notifications cannot start an item twice or leave it active forever.
export function observeItem(run, turn, item, completed, at = Date.now()) {
  if (
    !turn ||
    turn !== run?.turn ||
    run.finishing ||
    typeof item?.id !== 'string' ||
    !item.id.trim() ||
    item.id.length > 512
  )
    return false
  const kind = category(item)
  if (!kind) return false
  let state = states.get(run)
  if (!state || state.turn !== turn) {
    state = { turn, open: new Map(), done: new Set() }
    states.set(run, state)
  }
  const { open, done } = state
  const key = item.id
  if (done.has(key)) return false
  if (completed) {
    if (open.has(key) || open.size + done.size < maxItems) done.add(key)
    return open.delete(key)
  }
  if (open.has(key) || open.size + done.size >= maxItems) return false
  open.set(key, { kind, since: at })
  return true
}

export function liveActivity(run) {
  const state = states.get(run)
  if (
    !state ||
    run.turn !== state.turn ||
    !state.open.size ||
    run.finishing ||
    run.stop ||
    run.stopIssue ||
    run.checkingStop
  )
    return
  const groups = new Map()
  for (const { kind, since } of state.open.values()) {
    const row = groups.get(kind)
    // Reinsert in order of latest outstanding start, even on clock ties.
    groups.delete(kind)
    groups.set(kind, { kind, count: (row?.count ?? 0) + 1, since: row?.since ?? since })
  }
  return [...groups.values()].reverse()
}
