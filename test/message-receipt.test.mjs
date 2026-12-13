import assert from 'node:assert/strict'
import test from 'node:test'
import { messageReceipt } from '../server/message-receipt.mjs'

const msg = {
  id: 'one',
  from: 'me',
  to: 'other',
  kind: 'question',
  at: 100,
  state: 'sent',
  text: 'PRIVATE',
  result: 'PRIVATE',
  files: 'PRIVATE',
  remaining: 'PRIVATE',
}
const read = (messages, args = { id: 'one' }, id = 'me') => messageReceipt({ messages }, { id }, args)

test('the exact sender can distinguish confirmed stages and independent delivery issues', () => {
  const sent = { id: 'one', kind: 'question', state: 'sent', sentAt: 100 }
  assert.deepEqual(read([msg]), sent)
  const failed = { ...msg, receivedAt: 200, state: 'received', failed: true }
  assert.deepEqual(read([failed]), { ...sent, state: 'received', receivedAt: 200, issue: 'failed' })
  assert.deepEqual(read([{ ...failed, dismissed: true }]), {
    ...sent,
    state: 'received',
    receivedAt: 200,
    issue: 'dismissed',
  })
  assert.deepEqual(read([{ ...msg, kind: 'message', dismissed: true, withdrawnAt: 300 }]), {
    ...sent,
    kind: 'message',
    issue: 'withdrawn',
  })
  assert.deepEqual(read([{ ...msg, kind: 'message', defer: true, withdrawnAt: 300 }]), {
    ...sent,
    kind: 'message',
    deferred: true,
    issue: 'withdrawn',
  })
  const answered = { ...msg, receivedAt: 200, state: 'acted', actedAt: 300 }
  assert.deepEqual(read([answered]), { ...sent, state: 'acted', receivedAt: 200, actedAt: 300 })
})

test('receipt requests cannot enumerate IDs, discover unrelated messages or read messages sent on behalf of a thread', () => {
  const denied = /No receipt available/
  for (const rows of [
    [],
    [msg, msg],
    [{ ...msg, from: 'third' }],
    [{ ...msg, createdByUser: true }],
    [{ ...msg, from: undefined }],
    [{ ...msg, state: 'PRIVATE' }],
  ])
    assert.throws(() => read(rows), denied)
  assert.throws(() => read([msg], undefined, 'other'), denied)
  for (const args of [
    null,
    [],
    {},
    { id: 1 },
    { id: ' ' },
    { id: 'one', from: 'me' },
    { id: 'one', to: 'other' },
  ])
    assert.throws(() => read([msg], args), /exact message ID/)
})

test('a queued retry cannot erase a prior receipt or imply action', () => {
  const retry = { ...msg, state: 'sent', receivedAt: 201, failed: false }
  const received = { id: 'one', kind: 'question', state: 'received', sentAt: 100, receivedAt: 201 }
  assert.deepEqual(read([retry]), { ...received, retryPending: true })
  assert.deepEqual(read([{ ...retry, failed: true }]), { ...received, issue: 'failed' })
  assert.deepEqual(read([{ ...retry, dismissed: true }]), { ...received, issue: 'dismissed' })
})
