import assert from 'node:assert/strict'
import test from 'node:test'
import { id, makeProject } from '../server/store.mjs'
import {
  canStartTurn,
  hasUsageLimits,
  usageAction,
  usageGate,
  usageSnapshot,
  usageStarted,
} from '../server/usage/index.mjs'

function fixture(turnLimit) {
  const p = makeProject('Usage', null, 'main')
  p.workers = ['lead', 'docs', 'web', 'other'].map((id) => ({ id }))
  p.tasks = p.workers.map(({ id }) => ({ id, worker: id, status: 'queued' }))
  p.tasks[2].parent = 'lead'
  p.missions = [
    { id: 'plan', goal: 'Release', turnLimit, steps: [{ task: 'lead' }, { task: 'docs' }] },
    { id: 'side', goal: 'Other', steps: [{ task: 'other' }] },
  ]
  const gate = (index) => usageGate(p, p.workers[index], p.tasks[index])
  const increase = (args = {}) =>
    usageAction(p, {
      type: 'usageMissionIncrease',
      missionId: 'plan',
      total: turnLimit,
      turnLimit,
      additional: 1,
      ...args,
    })
  return { p, gate, increase }
}

test('disabled mission caps preserve unlimited defaults and never accept increases', () => {
  for (const cap of [0, undefined]) {
    const { p, gate, increase } = fixture(cap)
    assert.equal(hasUsageLimits(p), false)
    assert.equal(gate(0), undefined)
    assert.equal(p.usage, undefined)
    assert.deepEqual(usageSnapshot(p).missions, [])
    assert.throws(() => increase(), /budget has changed/)
  }
})

test('the dispatch check sees the last committed start across simultaneous stage bindings', () => {
  const { p, gate } = fixture(2)
  const [lead, docs] = p.workers
  for (const i of [0, 1]) {
    assert.equal(gate(i), undefined)
    p.workers[i].run = { key: id(), task: p.tasks[i].id }
  }
  assert.equal(gate(2).kind, 'capacity')
  assert.equal(gate(3), undefined)
  // Simulate one remaining turn at the dispatch boundary. Both bindings
  // checked the earlier state, and neither may block the other indefinitely.
  p.usage.roots['task:lead'] = { total: 1, turns: 1, peer: 0 }
  assert.equal(canStartTurn(p, docs), true)
  assert.equal(usageStarted(p, docs), true)
  assert.equal(canStartTurn(p, lead), false)
  assert.equal(usageSnapshot(p).waits[0].kind, 'mission')
  assert.equal(usageSnapshot(p).missions[0].total, 2)
  assert.equal(gate(3), undefined)
})

test('a mission increase and root renewal are separate decisions even while paused', () => {
  const { p, gate, increase } = fixture(3)
  p.paused = true
  p.missions[0].steps.push({ task: 'lead' })
  usageAction(p, { type: 'usageLimits', turns: 1, peer: 1, concurrent: 0 })
  p.usage.roots = {
    'task:lead': { total: 2, turns: 1, peer: 1 },
    'task:docs': { total: 1, turns: 0, peer: 0 },
    'message:lead': { total: 7, turns: 7, peer: 0 },
    'task:other': { total: 5, turns: 5, peer: 0 },
  }
  const original = structuredClone(p.usage.roots)
  const renew = { type: 'usageRenew', root: 'task:lead', total: 2 }
  assert.equal(gate(2).kind, 'mission')
  assert.equal(usageSnapshot(p).missions[0].total, 3)
  assert.throws(() => usageAction(p, renew), /budget has changed/)
  assert.throws(() => usageAction(p, { ...renew, root: 'mission:plan', total: 3 }), /budget has changed/)
  increase({ additional: 2 })
  assert.deepEqual(p.usage.roots, original)
  const [wait] = usageSnapshot(p).waits
  assert.equal(wait.kind, 'turns')
  assert.equal(wait.root, 'task:lead')
  assert.equal(wait.mission, undefined)
  usageAction(p, renew)
  assert.deepEqual(usageSnapshot(p).missions, [{ id: 'plan', goal: 'Release', total: 3, turnLimit: 5 }])
  assert.deepEqual(p.usage.roots['task:lead'], { total: 2, turns: 0, peer: 0 })
  assert.deepEqual(usageSnapshot(p).waits, [])
})

test('simulated turns enforce the cap and require an exact, current user decision', () => {
  const { p, gate, increase } = fixture(1)
  p.demo = true
  assert.equal(gate(0), undefined)
  usageStarted(p, p.workers[0], { demoTask: p.tasks[0] })
  p.tasks[0].status = 'working'
  assert.equal(gate(1).kind, 'mission')
  const before = structuredClone(p)
  for (const additional of [null, 0, -1, 1.1, '2', true, NaN, Infinity, 1_000_000, Number.MAX_SAFE_INTEGER])
    assert.throws(() => increase({ additional }), /positive whole number/)
  for (const args of [{ missionId: 'side' }, { total: 0 }, { turnLimit: 2 }, { total: '1' }])
    assert.throws(() => increase(args), /budget has changed/)
  assert.deepEqual(p, before)
  p.tasks[1].status = 'cancelled'
  assert.throws(() => increase(), /budget has changed/)
  assert.deepEqual(usageSnapshot(p).waits, [])
  assert.equal(gate(2).kind, 'mission')
  increase({ additional: 999_999 })
  assert.equal(p.missions[0].turnLimit, 1_000_000)
  assert.throws(() => increase(), /budget has changed/)
  assert.equal(gate(2), undefined)
})
