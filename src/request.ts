import { deliveryReport } from '../server/group-report.mjs'
import { digest } from './digest'

const callerKeys = new Set([
  'message',
  'completionRule',
  'createCompletionRules',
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
  // A slash command stays in its original chat until delivery is confirmed.
  // Reopening it after a lost reply must address the same receipt. A fresh
  // draft or any change to the reviewed payload starts a separate request.
  if (type === 'message' && typeof data.commandKey === 'string') {
    const { commandKey, ...fields } = data
    const key = 'message-' + (await digest(JSON.stringify([project, type, commandKey, fields])))
    data = { ...fields, key }
  }
  // All task, owner and guidance versions belong to the reviewed selection.
  // A manual retry after a lost reply can recover just that receipt, even
  // after a reload. Changing the selection creates a different request.
  const group = type === 'confirmMoveBriefs'
  // The server version already identifies this project, receipt and queue.
  // Retrying the same review after a lost response cannot create a second turn.
  const key =
    type === 'deliverSeparately' && typeof data.expectedVersion === 'string'
      ? 'separate-' + data.expectedVersion
      : group
        ? 'guidance-' + (await digest(JSON.stringify([project, type, data])))
        : callerKeys.has(type) && typeof data.key === 'string'
          ? data.key
          : crypto.randomUUID()
  const action = { ...data, type, project, key }
  const reviewed = type === 'resolveGroup' && Array.isArray(data.expectedAnswerVersions)
  let json
  try {
    json = await post(action)
    if (reviewed && !deliveryReport(json?.result, data.ids)) throw new Error('Unrecognized delivery report.')
  } catch (error) {
    // Never resubmit a check or review decision to find out if it succeeded.
    // A receipt lookup is local, read-only and bound to the exact action.
    const decision = type === 'resolve' && (data.revise === true || data.answer === 'Accept result')
    if ((decision || type === 'runCheck') && !(error as { rejected?: boolean })?.rejected) {
      const receipt = await post({
        type: 'readReviewReceipt',
        key: crypto.randomUUID(),
        project,
        original: action,
      }).catch(() => undefined)
      if (receipt?.result?.key === key) return receipt.result.result
      throw new Error('Relay could not confirm this action. Check the latest review before trying again.')
    }
    // Keep only the identity of an uncertain, reviewed delivery. The
    // original panel can look up this receipt without retrying the write.
    if (reviewed && !(error as { rejected?: boolean })?.rejected) {
      throw Object.assign(new Error('Relay could not confirm the shared answer.'), { receiptKey: key })
    }
    throw error
  }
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
  if (type === 'createCompletionRules') {
    const ids = json?.result
    if (
      !Array.isArray(data.rules) ||
      !Array.isArray(ids) ||
      ids.length !== data.rules.length ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== 'string' || !id.trim())
    )
      throw new Error('The saved rule receipt does not match the reviewed connections.')
  }
  return json.result
}

async function post(action: Record<string, unknown>) {
  const response = await fetch('/api/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(action),
  })
  const json = await response.json()
  if (!response.ok)
    throw Object.assign(new Error(json?.error || 'Request failed'), {
      rejected: response.status >= 400 && response.status < 500,
    })
  return json
}
