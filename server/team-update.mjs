import { createHash } from 'node:crypto'
import { checkDeferred } from './deferred-messages.mjs'
import { saveDraft } from './runtime-writes.mjs'
import { id } from './store.mjs'
import { tagUsageMessage } from './usage/index.mjs'
import { check, required } from './validation.mjs'
import { workerAccount } from './worker-profiles.mjs'

const exact = (value, fields) =>
  value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).length === fields.length &&
  fields.every((key) => Object.hasOwn(value, key))

const nonblank = (s) => typeof s === 'string' && !!s.trim()

function recipientLabel(row, index) {
  const name = [row?.name, row?.id].find(nonblank)
  return name ? '“' + name + '”' : 'Recipient ' + (index + 1)
}

// Keep recipient order because the result opens the first message. Hash
// only the reviewed fields in fixed order, independent of JSON key order.
function intent(a) {
  check(exact(a, ['type', 'project', 'key', 'recipients', 'text']), 'Unexpected team update fields.')
  required(a.text, 'Update')
  const rows = a.recipients
  check(Array.isArray(rows) && rows.length >= 2 && rows.length <= 50, 'Choose 2 to 50 teammates.')
  const seen = new Set()
  const recipients = []
  for (const [i, row] of rows.entries()) {
    const label = recipientLabel(row, i)
    check(
      exact(row, ['id', 'name', 'role']) && [row.id, row.name, row.role].every(nonblank),
      label + ' needs an exact ID, name and role.',
    )
    check(!seen.has(row.id), label + ' was selected more than once.')
    seen.add(row.id)
    recipients.push([row.id, row.name, row.role])
  }
  return createHash('sha256')
    .update(JSON.stringify([a.type, a.project, recipients, a.text]))
    .digest('hex')
}

export function sendUpdate(coordinator, p, a, op) {
  check(!p.demo && p.id === a.project, 'Choose a real project to share a team update.')
  const updateRequest = intent(a)
  const prior = p.calls[op]
  if (prior) {
    check(prior.updateRequest === updateRequest, 'This request key already belongs to a different action.')
    return prior.result
  }
  // A single send may have saved its message before its action receipt.
  const key = a.key.trim()
  check(
    !p.messages.some((m) => m.id === key || m.id === a.key),
    'This request key already belongs to a message.',
  )
  // Keep new team sends behind an explicit recovery, even if a retry
  // of an earlier send has already returned its original receipt.
  check(!coordinator.runtimeWrites.hold(p), 'Retry saving pending project activity before sharing an update.')

  // Validate the entire selection before writing. An exact retry above must
  // still work if the first send filled a queue or the roster has changed.
  const at = Date.now()
  const updateId = id()
  const messages = []
  const events = []
  for (const [i, row] of a.recipients.entries()) {
    const label = recipientLabel(row, i)
    const matches = p.workers.filter((w) => w.id === row.id)
    const [worker] = matches
    check(
      matches.length === 1 &&
        worker.provider !== 'claude' &&
        !worker.archived &&
        !coordinator.archiving.has(worker),
      label + ' is unavailable. Choose an active teammate.',
    )
    check(
      worker.name === row.name && worker.role === row.role,
      label + ' changed. Review the recipient again.',
    )
    const m = {
      id: id(),
      updateId,
      to: worker.id,
      at,
      kind: 'message',
      state: 'sent',
      createdByUser: true,
      defer: true,
      text: a.text,
    }
    try {
      // A profile can disappear or enter a login hold after review. A
      // configured but offline account may still wait for its next turn.
      workerAccount(coordinator, worker)
      checkDeferred(p, worker.id, m)
    } catch (cause) {
      throw new Error('Could not queue the update for ' + label + '. ' + cause.message, { cause })
    }
    tagUsageMessage(p, m)
    messages.push(m)
    events.push({
      id: id(),
      at,
      worker: worker.id,
      kind: 'message',
      text: 'Queued a message for ' + worker.name + '’s next assignment',
      ref: m.id,
    })
  }

  const receipt = { updateRequest, result: messages[0].id }
  const changes = {
    messages: [...messages, ...p.messages],
    events: [...events, ...p.events].slice(0, 200),
    calls: { ...p.calls, [op]: receipt },
  }
  // Store.history reads newest inserts first, matching the visible event list.
  saveDraft(coordinator, p, { ...p, ...changes }, [...events].reverse())
  Object.assign(p, changes)
  coordinator.changed()
  return receipt.result
}
