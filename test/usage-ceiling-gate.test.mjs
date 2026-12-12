import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import {
  canStartTurn,
  hasUsageLimits,
  tagUsageMessage,
  usageAction,
  usageGate,
  usageSnapshot,
  usageStarted,
} from '../server/usage/index.mjs'

const root = 'task:lead'

function fixture(ceiling) {
  const p = makeProject('Ceiling', null, 'main')
  p.workers = ['lead', 'dev', 'qa', 'other', 'peer'].map((id) => ({ id }))
  p.tasks = p.workers.slice(0, 4).map(({ id }, i) => ({
    id,
    worker: id,
    parent: [undefined, 'lead', 'dev'][i],
    status: 'queued',
    deps: [],
  }))
  p.usage = { roots: {}, workers: {}, waits: {}, ceilings: { [root]: ceiling } }
  const gate = (i) => usageGate(p, p.workers[i], p.tasks[i])
  const m = { id: 'reply', from: 'qa', to: 'peer', state: 'sent', kind: 'message', task: 'qa' }
  tagUsageMessage(p, m)
  p.messages.push(m)
  const peerGate = () => usageGate(p, p.workers[4], undefined, m)
  return { p, gate, peerGate }
}

test('a ceiling alone reserves the final start and counts a lost acknowledgement exactly once', () => {
  const { p, gate, peerGate } = fixture(12)
  const [lead, , , other] = p.workers
  p.usage.roots[root] = { total: 11, turns: 0, peer: 0 }
  assert.equal(hasUsageLimits(p), true)
  assert.equal(gate(0), undefined)
  lead.run = { key: 'binding', task: 'lead' }
  assert.equal(gate(2).kind, 'capacity')
  assert.equal(peerGate().kind, 'capacity')
  assert.equal(gate(3), undefined)
  assert.equal(canStartTurn(p, lead), true)
  assert.equal(usageStarted(p, lead), true)
  assert.equal(usageStarted(p, lead), false)
  assert.equal(gate(2).escalate, true)
  assert.equal(peerGate().escalate, false)
  const { waits } = usageSnapshot(p)
  assert.equal(waits.length, 2)
  for (const wait of waits) {
    assert.equal(wait.kind, 'ceiling')
    assert.equal(wait.root, root)
    assert.equal(wait.turnLimit, 12)
  }
  assert.deepEqual(p.usage.roots[root], { total: 12, turns: 1, peer: 0 })
  assert.equal(usageGate(p, other, undefined, { id: 'lead', createdByUser: true }), undefined)
  assert.equal(gate(3), undefined)
})

test('a lower ceiling during two bindings lets only the first actual submission through', () => {
  const { p, gate, peerGate } = fixture(10)
  const [, dev, , , peer] = p.workers
  p.usage.limits = { concurrent: 2, turns: 3, peer: 1 }
  p.usage.roots[root] = { total: 8, turns: 1, peer: 0 }
  assert.equal(gate(1), undefined)
  dev.run = { key: 'bind-child', task: 'dev' }
  assert.equal(peerGate(), undefined)
  peer.run = { key: 'bind-peer', delivery: 'reply' }
  assert.equal(gate(3).kind, 'capacity')
  p.usage.ceilings[root] = 9
  assert.equal(gate(3), undefined)
  assert.equal(canStartTurn(p, peer), true)
  assert.equal(usageStarted(p, peer), true)
  assert.equal(canStartTurn(p, dev), false)
  assert.deepEqual(p.usage.roots[root], { total: 9, turns: 2, peer: 1 })
  assert.equal(gate(2).kind, 'ceiling')
  assert.equal(gate(3), undefined)
})

test('an example project applies a ceiling to simulated starts without resetting other budgets', () => {
  const { p, gate } = fixture(1)
  p.demo = true
  assert.equal(gate(0), undefined)
  assert.equal(usageStarted(p, p.workers[0], { demoTask: p.tasks[0] }), true)
  p.tasks[0].status = 'working'
  assert.equal(gate(2).kind, 'ceiling')
  assert.equal(gate(3), undefined)
  delete p.usage.ceilings
  assert.equal(hasUsageLimits(p), false)
  assert.equal(gate(2), undefined)
  assert.deepEqual(usageSnapshot(p).waits, [])
  assert.deepEqual(p.usage.roots[root], { total: 1, turns: 1, peer: 0 })
})

test('mission, assignment and renewable peer holds each require their own decision', () => {
  const { p, peerGate } = fixture(4)
  p.usage.limits = { concurrent: 0, turns: 3, peer: 1 }
  p.usage.roots[root] = { total: 4, turns: 2, peer: 1 }
  p.missions = [{ id: 'run', turnLimit: 4, steps: [{ task: 'lead' }] }]
  const renew = { type: 'usageRenew', root, total: 4 }
  assert.equal(peerGate().kind, 'mission')
  usageAction(p, { type: 'usageMissionIncrease', missionId: 'run', turnLimit: 4, total: 4, additional: 2 })
  assert.equal(usageSnapshot(p).waits[0].kind, 'ceiling')
  assert.throws(() => usageAction(p, renew), /budget has changed/)
  p.usage.ceilings[root] = 5
  assert.equal(usageSnapshot(p).waits[0].kind, 'peer')
  usageAction(p, renew)
  assert.deepEqual(p.usage.roots[root], { total: 4, turns: 0, peer: 0 })
  assert.equal(peerGate(), undefined)
  const peer = p.workers[4]
  peer.run = { key: 'retry', delivery: 'reply' }
  assert.equal(usageStarted(p, peer), true)
  assert.equal(usageGate(p, p.workers[1], p.tasks[1]).kind, 'ceiling')
  assert.equal(usageSnapshot(p).missions[0].total, 5)
})
