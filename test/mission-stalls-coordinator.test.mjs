import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { missionStalls } from '../src/missions/ProgressStalls.mjs'

async function launch(t, prerequisites) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Audit', '/fixture', 'main')
  project.workers = Array.from({ length: 13 }, (_, i) => ({
    id: 'w' + (i + 1),
    name: 'Worker ' + (i + 1),
    role: 'Tester',
    lead: i === 0,
    chat: [],
  }))
  db.save(project)
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    rpc: async (method) => (method === 'turn/start' ? { turn: { id: id() } } : {}),
  })
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async (_, w) => {
    w.codex = w.id
  }
  const p = c.projects[0]
  const act = async (type, data) => {
    await c.action({ type, key: id(), project: p.id, ...data })
    await flush()
  }
  const steps = p.workers.slice(0, 12).map(({ id }, i) => ({
    id,
    worker: id,
    title: 'Test ' + id,
    deps: prerequisites(i + 1),
  }))
  await act('launchMission', { missionId: 'release', goal: 'Verify release', steps, turnLimit: 1 })
  c.pump(p)
  return { c, p, act, view: () => c.snapshot().projects[0] }
}

function oneBudget(snapshot, stages) {
  const { items, affected } = missionStalls(snapshot, snapshot.missions[0])
  assert.equal(items.length, 1)
  assert.deepEqual(items[0].panel, { kind: 'usage', id: 'budget:mission:release' })
  assert.deepEqual(items[0].stages, stages)
  assert.equal(affected, stages.length)
}

test('two denied roots with nine shared dependents have one mission budget decision', async (t) => {
  const { act, view } = await launch(t, (n) => (n <= 3 ? [] : ['w2', 'w3']))
  assert.equal(view().usage.waits.length, 2)
  oneBudget(view(), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])

  // The increased allowance is fully used, but no ready turn is denied.
  await act('usageMissionIncrease', { missionId: 'release', total: 1, turnLimit: 1, additional: 2 })
  const fresh = view()
  assert.equal(fresh.usage.missions[0].total, 3)
  assert.deepEqual(fresh.usage.waits, [])
  assert.deepEqual(missionStalls(fresh, fresh.missions[0]).items, [])
})

test('one delegated task outside the graph can hold every stage of a mission', async (t) => {
  const { c, p, view } = await launch(t, (n) => (n === 1 ? [] : ['w1']))
  const lead = p.workers[0]
  const child = c.agent(p, lead, 'relay_delegate', { to: p.workers[12].name, goal: 'Test a dependency' })
  await flush()
  await c.finish(p, lead, { id: lead.run.turn, status: 'completed' })
  await flush()
  const snapshot = view()
  assert.deepEqual(
    snapshot.usage.waits.map((w) => w.task),
    [child.task],
  )
  assert.ok(snapshot.missions[0].steps.every((s) => s.task !== child.task))
  oneBudget(snapshot, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
})
