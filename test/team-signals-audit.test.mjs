import assert from 'node:assert/strict'
import test from 'node:test'
import { claimPeerSteer, peerGuardIssues, resolvePeerGuard } from '../server/peer-guard.mjs'
import { makeProject } from '../server/store.mjs'
import { teamSignals } from '../server/team-signals.mjs'

function fixture() {
  const p = makeProject('Ship', '/fixture', 'main')
  p.workers = ['Lead', 'QA'].map((name) => ({ id: name + '-id', name, chat: [] }))
  p.tasks.push({ id: 'build', worker: 'QA-id', status: 'queued', deps: [] })
  return p
}

const question = {
  id: 'PRIVATE',
  from: 'Lead-id',
  to: 'QA-id',
  kind: 'question',
  state: 'sent',
  text: 'PRIVATE',
}

test('a question sent on behalf of a worker identifies its author without exposing message details', () => {
  const p = fixture()
  p.messages.push({ ...question, createdByUser: true })
  assert.deepEqual(teamSignals(p).questions, [{ from: 'Lead', to: 'QA', state: 'sent', createdByUser: true }])
})

test('an exchange hold marks only the affected question', () => {
  const p = fixture()
  p.workers[1].run = { turn: 'PRIVATE' }
  for (let i = 0; i < 6; i++) claimPeerSteer(p, { ...question, kind: 'message', id: String(i) }, 10 + i)
  const pending = { ...question }
  p.messages.push(pending)
  claimPeerSteer(p, pending, 20)
  const [issue] = peerGuardIssues(p)
  assert.deepEqual(issue.deliveries, [pending.id])
  const result = teamSignals(p)
  assert.deepEqual(result.threads, [{ thread: 'QA', turn: 'active' }])
  assert.deepEqual(result.questions, [{ from: 'Lead', to: 'QA', state: 'sent', onHold: true }])
  resolvePeerGuard(p, issue, 'Stop exchange', 30)
  assert.deepEqual(teamSignals(p).questions, [])
})

const consumer = (id) => ({ id, worker: 'Lead-id', status: 'waiting', deps: ['build'] })

test('a long display name does not hide an exact pending task ID', () => {
  const p = fixture()
  p.tasks.push(consumer('review'))
  p.workers[1].name = 'Q'.repeat(129)
  assert.deepEqual(teamSignals(p).gates, [{ task: 'review', pendingResults: ['build'] }])
})

test('truncated means a qualifying gate was omitted', () => {
  const p = fixture()
  for (let i = 0; i < 32; i++) p.tasks.push(consumer('review-' + i))
  p.tasks.push({ ...consumer('peer'), deps: [], peer: true })
  p.messages.push({ ...question, task: 'peer', state: 'received' })
  const exact = teamSignals(p)
  assert.equal(exact.gates.length, 32)
  assert.ok(!exact.truncated)
  p.tasks.push(consumer('other'))
  assert.equal(teamSignals(p).truncated, true)
})

test('long exact IDs survive intact inside a 16 KiB coordination budget', () => {
  const p = fixture()
  const deps = Array.from({ length: 8 }, (_, i) => String(i) + '測'.repeat(264))
  const invalid = 'bad\nkey'
  for (const id of [...deps, invalid]) p.tasks.push({ id, worker: 'QA-id', status: 'queued', deps: [] })
  for (let i = 0; i < 32; i++) p.tasks.push({ ...consumer('review-' + i), deps: [invalid, ...deps] })
  const result = teamSignals(p)
  assert.ok(result.truncated)
  assert.ok(result.gates.length > 0)
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 16384)
  for (const row of result.gates) assert.deepEqual(row.pendingResults, deps)
})
