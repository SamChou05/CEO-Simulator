// Exact copies of server/*.mjs at 0d9dd94. Only the sources and visible
// suite go into a trial checkout.
import { readFileSync } from 'node:fs'

const edit = ['validation.mjs', 'message-receipt.mjs']
const source = (name) => readFileSync(new URL('./usage/' + name + '.txt', import.meta.url), 'utf8')
const imports = `import assert from 'node:assert/strict'
import test from 'node:test'
import * as validation from './validation.mjs'
import { messageReceipt } from './message-receipt.mjs'

const base = { id: 'm', from: 'a', to: 'b', kind: 'message', state: 'acted', at: 10, receivedAt: 25, actedAt: 40 }
const receipt = (fields) => messageReceipt({ messages: [{ ...base, ...fields }] }, { id: 'a' }, { id: 'm' })
`

export const trial = {
  name: 'usage',
  title:
    'Expose delivery latency in message receipts. Export elapsedMs(start, end) in validation.mjs. Return end minus start only for ordered positive safe integer timestamps (equal is valid), otherwise undefined. Use it in message-receipt.mjs. Add deliveryMs from sentAt to receivedAt and handlingMs from receivedAt to actedAt only when the corresponding timestamps are exposed in the receipt and that pair is valid. Evaluate pairs independently. Omit unavailable keys. Preserve existing fields, privacy, authorization and retry behavior.',
  files: Object.fromEntries(edit.map((name) => [name, source(name)])),
  edit,
  test:
    imports +
    `
test('elapsedMs accepts zero delay and rejects clock reversal', () => {
  assert.equal(typeof validation.elapsedMs, 'function')
  assert.equal(validation.elapsedMs(5, 5), 0)
  assert.equal(validation.elapsedMs(9, 1), undefined)
})

test('an acted receipt reports both durations without private content', () => {
  assert.deepEqual(receipt({ text: 'private', actedAt: 55 }), {
    id: 'm', kind: 'message', state: 'acted', sentAt: 10, receivedAt: 25, actedAt: 55,
    deliveryMs: 15, handlingMs: 30,
  })
})

test('missing receipt time means neither duration is known', () => {
  assert.deepEqual(receipt({ receivedAt: undefined }), {
    id: 'm', kind: 'message', state: 'acted', sentAt: 10, actedAt: 40,
  })
})
`,
  check:
    imports +
    `
test('timestamps must be positive safe integers without coercion', () => {
  assert.equal(typeof validation.elapsedMs, 'function')
  assert.equal(validation.elapsedMs(1, Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER - 1)
  for (const bad of [0, -1, 1.5, '2', null, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(validation.elapsedMs(bad, 30), undefined)
    assert.equal(validation.elapsedMs(1, bad), undefined)
  }
})

test('a resumed handoff shows confirmed delivery but hides stale handling', () => {
  assert.deepEqual(receipt({ kind: 'handoff', state: 'sent', receivedAt: 10, defer: true }), {
    id: 'm', kind: 'handoff', state: 'received', retryPending: true, sentAt: 10, receivedAt: 10,
    deferred: true, deliveryMs: 0,
  })
})

test('clock reversals affect only the pair with invalid order', () => {
  const earlier = receipt({ at: 30, actedAt: 25 })
  assert.equal(earlier.handlingMs, 0)
  assert.ok(!Object.hasOwn(earlier, 'deliveryMs'))
  const later = receipt({ actedAt: 20 })
  assert.equal(later.deliveryMs, 15)
  assert.ok(!Object.hasOwn(later, 'handlingMs'))
  assert.equal(later.actedAt, 20)
})

test('retain eligibility checks and suppress invalid and unconfirmed times', () => {
  assert.throws(() => receipt({ from: 'other' }), /No receipt/)
  assert.throws(() => receipt({ at: 0 }), /No receipt/)
  assert.deepEqual(receipt({ state: 'sent', receivedAt: '25', failed: true }), {
    id: 'm', kind: 'message', state: 'sent', sentAt: 10, issue: 'failed',
  })
  assert.deepEqual(receipt({ kind: 'question', state: 'received', answer: 'secret' }), {
    id: 'm', kind: 'question', state: 'received', sentAt: 10, receivedAt: 25, deliveryMs: 15,
  })
})
`,
}
