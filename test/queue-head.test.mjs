import assert from 'node:assert/strict'
import test from 'node:test'
import { nextDelivery } from '../server/delivery.mjs'
import { dispatchHead } from '../server/queue-head.mjs'
import { usageGate, usageWaits } from '../server/usage/budget.mjs'

function fixture() {
  const w = { id: 'A', name: 'Ada' }
  const peer = { id: 'B', name: 'Ben' }
  const first = { id: 'first', worker: 'A', title: 'Document API', status: 'queued', deps: [] }
  const second = { ...first, id: 'second', title: 'Implement API', files: 'src/api.ts' }
  const other = { ...first, id: 'other', worker: 'B', files: 'src', status: 'completed' }
  const p = { workers: [w, peer], tasks: [first, second, other], messages: [], issues: [] }
  const select = (connected = true) => dispatchHead(p, w, nextDelivery(p, w.id), connected)
  const hold = () => {
    const { task, delivery } = select()
    const root = 'task:' + task.id
    p.usage = { roots: { [root]: { turns: 1 } }, limits: { turns: 1 }, workers: {}, waits: {} }
    assert.equal(usageGate(p, w, task, delivery).kind, 'turns')
    assert.equal(usageWaits(p)[0].task, task.id)
  }
  return { p, w, peer, first, second, other, select, hold }
}

test('a reply selects the same non-head assignment in dispatch and budget renewal', () => {
  const { p, first, second, other, select, hold } = fixture()
  const reply = { id: 'answer', state: 'sent', to: 'A', replyTo: 'q', resume: second.id }
  p.messages.push(reply)
  assert.deepEqual(select(), { task: second, delivery: reply })
  hold()
  other.parent = second.id
  other.status = 'working'
  assert.equal(select(), undefined)
  assert.deepEqual(usageWaits(p), [])
  other.status = 'completed'
  assert.equal(usageWaits(p)[0].message, reply.id)
  second.status = 'waiting'
  assert.equal(select().task, first)
  assert.deepEqual(usageWaits(p), [])
})

test('a held question may yield to unrelated work but never to its asking assignment', () => {
  const { p, first, second, select, hold } = fixture()
  hold()
  const question = { id: 'q', from: 'A', to: 'B', state: 'sent', kind: 'question', task: second.id }
  p.messages.push(question)
  assert.equal(select(), undefined)
  assert.deepEqual(usageWaits(p), [])
  p.peerGuards = [{ from: 'B', to: 'A', hold: { id: 'exchange' } }]
  assert.equal(select().task, first)
  assert.equal(usageWaits(p)[0].task, first.id)
  question.task = first.id
  assert.equal(select(), undefined)
  assert.deepEqual(usageWaits(p), [])
})

test('offline dispatch can escalate a cancelled prerequisite, and an inline demo receipt goes first', () => {
  const { p, first, second, other, select } = fixture()
  other.status = 'cancelled'
  second.status = 'waiting'
  second.deps = [other.id]
  const before = structuredClone(p)
  const cancelled = select(false)
  assert.equal(cancelled.issue.kind, 'dependency')
  assert.equal(cancelled.task, second)
  assert.deepEqual(p, before)
  const message = { id: 'note', to: 'A', state: 'sent', kind: 'message' }
  p.messages.push(message)
  assert.equal(select(false), undefined)
  assert.deepEqual(select(), { task: undefined, delivery: message })
  p.demo = true
  assert.deepEqual(select(false), { task: first, delivery: undefined })
})

test('overlap during checkout verification stays queued until the owner starts', () => {
  const { p, peer, second, other, select } = fixture()
  p.messages.push({ id: 'answer', state: 'sent', to: 'A', replyTo: 'q', resume: second.id })
  peer.run = { task: other.id, checking: true }
  other.status = 'waiting'
  assert.equal(select(), undefined)
  other.status = 'working'
  delete peer.run.checking
  const before = structuredClone(p)
  const blocked = select()
  assert.equal(blocked.task, second)
  assert.equal(blocked.issue.kind, 'overlap')
  assert.equal(blocked.issue.other, other.id)
  assert.deepEqual(p, before)
})
