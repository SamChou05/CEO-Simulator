import { digest } from './digest'

const callerKeys = new Set([
  'message',
  'sendUpdate',
  'shareNote',
  'task',
  'chat',
  'startFirstTask',
  'worker',
  'recoverResult',
  'dismissRetry',
])

export async function request(type: string, project: string, data: Record<string, unknown> = {}) {
  // All task, owner and guidance versions belong to the reviewed selection.
  // A manual retry after a lost reply can recover just that receipt, even
  // after a reload. Changing the selection creates a different request.
  const group = type === 'confirmMoveBriefs'
  const key = group
    ? 'guidance-' + (await digest(JSON.stringify([project, type, data])))
    : callerKeys.has(type) && typeof data.key === 'string'
      ? data.key
      : crypto.randomUUID()
  const response = await fetch('/api/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...data, type, project, key }),
  })
  const json = await response.json()
  if (!response.ok)
    throw Object.assign(new Error(json?.error || 'Request failed'), {
      rejected: response.status >= 400 && response.status < 500,
    })
  if (group) {
    const ids = json?.result
    const rows = data.items
    if (
      !Array.isArray(rows) ||
      !Array.isArray(ids) ||
      ids.length !== rows.length ||
      rows.some((row, i) => !row?.task || ids[i] !== row.task)
    )
      throw new Error('The confirmation receipt does not match the selected assignments.')
  }
  return json.result
}
