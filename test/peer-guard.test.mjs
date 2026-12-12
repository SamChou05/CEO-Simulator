import assert from 'node:assert/strict'
import test from 'node:test'
import {
  claimPeerSteer,
  heldByPeerGuard,
  peerGuardIssues,
  prunePeerGuards,
  resolvePeerGuard,
} from '../server/peer-guard.mjs'

const project = (id = 'one') => ({
  id,
  workers: ['A', 'B', 'C'].map((id) => ({ id, name: 'Agent ' + id })),
  tasks: [],
  messages: [],
  issues: [],
})
function post(p, fields = {}) {
  const m = { id: 'm' + p.messages.length, from: 'A', to: 'B', kind: 'message', state: 'sent', ...fields }
  p.messages.unshift(m)
  return m
}
function steer(p, m, at) {
  assert.equal(claimPeerSteer(p, m, at), null)
  m.attempt = 'turn'
  m.state = 'received'
}
function burst(p, at = 1000) {
  for (let i = 0; i < 6; i++) steer(p, post(p, i % 2 ? { from: 'B', to: 'A' } : {}), at)
}

test('both directions share one six-steer limit and one persistent, nonblocking alert', () => {
  const p = project()
  burst(p)
  const seventh = post(p)
  const alert = claimPeerSteer(p, seventh, 1001)
  assert.equal(alert.kind, 'exchange')
  assert.equal(alert.peer, 'A')
  assert.equal(alert.worker, 'B')
  assert.equal(alert.message, seventh.id)
  assert.equal(seventh.state, 'sent')
  assert.equal(seventh.attempt, undefined)
  const reverse = post(p, { from: 'B', to: 'A', kind: 'handoff' })
  assert.ok(heldByPeerGuard(p, reverse))
  assert.equal(claimPeerSteer(p, reverse, 1010).id, alert.id)
  const saved = JSON.stringify(p)
  const [current] = peerGuardIssues(p)
  assert.deepEqual(current.deliveries, [seventh.id, reverse.id])
  assert.equal(JSON.stringify(p), saved)
  assert.deepEqual(p.issues, [])
  const restarted = JSON.parse(saved)
  prunePeerGuards(restarted, 300000)
  assert.deepEqual(peerGuardIssues(restarted), [current])
  assert.ok(heldByPeerGuard(restarted, restarted.messages[0]))
})

test('the rolling minute removes individual timestamps at the boundary', () => {
  const p = project()
  for (let i = 0; i < 6; i++) steer(p, post(p), 1000 + 10000 * i)
  steer(p, post(p), 61000)
  assert.ok(claimPeerSteer(p, post(p), 61001))
  assert.equal(p.peerGuards[0].times.length, 6)
})

test('user actions, replies, and messages with an existing delivery outcome are never held or counted', () => {
  const p = project()
  const exempt = [
    { from: undefined },
    { createdByUser: true },
    { replyTo: 'pending-question', resume: 'assignment' },
    { replyTo: 'question-without-task' },
    { dismissed: true },
    { failed: true },
    { attempt: 'already-sent' },
    { state: 'received' },
    { state: 'acted' },
  ].map((fields) => post(p, fields))
  // Direct user steering carries no message.
  assert.equal(claimPeerSteer(p, undefined, 500), null)
  for (const m of exempt) assert.equal(claimPeerSteer(p, m, 500), null)
  assert.equal(p.peerGuards, undefined)
  burst(p)
  const held = post(p)
  const issue = claimPeerSteer(p, held, 1001)
  const before = structuredClone(exempt)
  for (const m of exempt) {
    assert.equal(heldByPeerGuard(p, m), false)
    assert.equal(claimPeerSteer(p, m, 1002), null)
  }
  assert.deepEqual(resolvePeerGuard(p, issue, 'Stop exchange', 1003), [held])
  assert.deepEqual(exempt, before)
})

test('permission releases this exchange once and never disables the next limit', () => {
  const p = project()
  burst(p)
  const held = post(p)
  const first = claimPeerSteer(p, held, 1000)
  assert.deepEqual(resolvePeerGuard(p, first, 'Allow 6 more', 1000), [])
  assert.equal(heldByPeerGuard(p, held), false)
  assert.equal(held.state, 'sent')
  assert.ok(!held.dismissed)
  steer(p, held, 1000)
  for (let i = 0; i < 5; i++) steer(p, post(p), 1000)
  const next = claimPeerSteer(p, post(p), 1000)
  assert.notEqual(next.id, first.id)
  assert.throws(() => resolvePeerGuard(p, first, 'Allow 6 more', 1000), /changed/)
  assert.deepEqual(peerGuardIssues(p), [next])
})

test('a grant and a stop are restricted to the reviewed pair and project', () => {
  const a = project()
  const b = project('two')
  for (const p of [a, b]) {
    burst(p)
    claimPeerSteer(p, post(p), 1000)
  }
  const [first] = peerGuardIssues(a)
  const [other] = peerGuardIssues(b)
  assert.throws(() => resolvePeerGuard(b, first, 'Allow 6 more', 1000), /changed/)
  assert.throws(() => resolvePeerGuard(a, { ...first, worker: 'C' }, 'Allow 6 more', 1000), /changed/)
  assert.throws(() => resolvePeerGuard(a, first, 'Always allow', 1000), /action/)
  for (let i = 0; i < 6; i++) steer(a, post(a, { to: 'C' }), 1000)
  const second = claimPeerSteer(a, post(a, { to: 'C' }), 1000)
  resolvePeerGuard(a, first, 'Allow 6 more', 1000)
  assert.deepEqual(peerGuardIssues(a), [second])
  assert.deepEqual(peerGuardIssues(b), [other])
})

test('stopping dismisses pending automatic messages and interrupts a waiting sender without restarting either turn', () => {
  const p = project()
  p.tasks.push(
    { id: 'waiting', worker: 'A', status: 'waiting' },
    { id: 'active', worker: 'B', status: 'working' },
  )
  burst(p)
  const question = post(p, { kind: 'question', task: 'waiting' })
  const issue = claimPeerSteer(p, question, 1001)
  const followup = post(p, { from: 'B', to: 'A', task: 'active' })
  const unrelated = post(p, { to: 'C' })
  assert.throws(() => resolvePeerGuard(p, issue, 'Stop exchange', 1050), /changed/)
  assert.deepEqual(resolvePeerGuard(p, peerGuardIssues(p)[0], 'Stop exchange', 1050), [question, followup])
  assert.ok(question.dismissed && followup.dismissed)
  assert.equal(question.state, 'sent')
  assert.deepEqual(
    p.tasks.map((t) => t.status),
    ['interrupted', 'working'],
  )
  assert.ok(!unrelated.dismissed)
  assert.deepEqual(peerGuardIssues(p), [])
  // Stop does not grant another immediate burst or impose a permanent ban.
  const immediate = post(p)
  assert.ok(claimPeerSteer(p, immediate, 1100))
  immediate.dismissed = true
  prunePeerGuards(p, 1100)
  assert.deepEqual(peerGuardIssues(p), [])
  prunePeerGuards(p, 61000)
  assert.equal(p.peerGuards, undefined)
  steer(p, post(p), 61001)
})

test('retiring one held request leaves other pending messages visible until the last is withdrawn', () => {
  const p = project()
  burst(p)
  const one = post(p, { kind: 'question' })
  const alert = claimPeerSteer(p, one, 1001)
  const two = post(p)
  one.dismissed = true
  prunePeerGuards(p, 1002)
  assert.equal(peerGuardIssues(p)[0].message, two.id)
  two.dismissed = true
  prunePeerGuards(p, 1003)
  assert.deepEqual(peerGuardIssues(p), [])
  assert.throws(() => resolvePeerGuard(p, alert, 'Allow 6 more', 1003), /changed/)
})
