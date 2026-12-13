/** @param {unknown} v */
export const identifier = (v) => typeof v === 'string' && /^[a-zA-Z0-9_.:-]{1,256}$/.test(v)

// Codex may omit redundant IDs. An explicit mismatch invalidates the
// response even when two threads share a native turn ID. Check only
// protocol envelopes, never arbitrary content inside tool arguments.
export function matchesThread(row, threadId) {
  return row?.threadId === undefined || row.threadId === threadId
}

export function matchesItem(row, threadId, turnId) {
  return (
    row?.turnId === turnId &&
    matchesThread(row, threadId) &&
    matchesThread(row.item, threadId) &&
    (row.item?.turnId === undefined || row.item.turnId === turnId)
  )
}
