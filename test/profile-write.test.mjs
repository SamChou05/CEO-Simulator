import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Profiles', '/fixture', 'main')
  seed.workers = ['Lead', 'QA'].map((name) => ({
    id: name,
    name,
    role: 'Engineer',
    lead: name === 'Lead',
    codex: name,
    chat: [],
  }))
  db.save(seed)
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    rpc: async (method) => {
      if (method === 'turn/start') return { turn: { id: id() } }
      throw new Error('Unexpected command ' + method)
    },
  })
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const p = c.projects[0]
  const act = (type, data) => c.action({ type, project: p.id, key: id(), ...data })
  const fail = () =>
    db.db.exec(
      "CREATE TEMP TRIGGER fault BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT,'failed event'); END",
    )
  const recover = () => db.db.exec('DROP TRIGGER fault')
  return { db, p, c, client, act, fail, recover }
}

for (const [type, fields] of [
  ['worker', { name: 'New lead', role: 'Owner', lead: true }],
  ['editWorker', { id: 'QA', name: 'QA', role: 'Owner', lead: true, receiveDelegation: false }],
  ['workerGoal', { worker: 'Lead', text: 'Inspect database migrations', expectedRevision: 0 }],
  ['limits', { workerLimit: 7, isolated: true, defaultReview: true }],
]) {
  test(type + ' rolls back changes and the receipt if history cannot be written', async (t) => {
    const { db, p, c, act, fail, recover } = fixture(t)
    const [lead] = p.workers
    await act('task', { worker: lead.id, title: 'Coordinate' })
    await flush()
    const run = lead.run
    assert.equal(run.leadGrant, true)
    const before = structuredClone(p)
    const durable = db.load()
    const history = db.history(p)
    const key = id()
    const submit = () => act(type, { key, ...fields })
    fail()
    await assert.rejects(submit(), /failed event/)
    assert.deepEqual(db.load(), durable)
    assert.deepEqual(p, before)
    assert.equal(lead.run, run)
    assert.deepEqual(db.history(p), history)
    assert.equal(c.runtimeWrites.hold(p), undefined)
    recover()
    const result = await submit()
    assert.equal(await submit(), result)
    await assert.rejects(act('worker', { name: 'Other', role: 'Other', key }), /different action/)
    assert.equal(db.history(p).length, history.length + 1)
    assert.deepEqual(db.history(p), db.load()[0].events)
    assert.equal(lead.run, run)
    assert.equal(!!lead.run.leadGrant, !fields.lead)
    assert.equal(p.workers.find((w) => w.lead).id, fields.lead ? result : lead.id)
    assert.deepEqual(JSON.parse(JSON.stringify(p)), db.load()[0])
  })
}

test('fork retries match only the same request through acknowledgement loss and restart', async (t) => {
  const { db, c, client, act, p } = fixture(t)
  const gate = Promise.withResolvers()
  let count = 0
  client.rpc = async (method) => {
    if (method === 'thread/name/set') return {}
    assert.equal(method, 'thread/fork')
    count++
    return gate.promise
  }
  const key = id()
  const request = { key, role: 'QA', name: 'Review', fork: 'Lead' }
  const wrong = { ...request, forkPoint: { item: id(), digest: '0'.repeat(64) } }
  const forks = Promise.all([
    act('worker', request),
    act('worker', { name: 'Review', role: 'QA', key, fork: 'Lead' }),
  ])
  await assert.rejects(act('worker', wrong), /different action/)
  await assert.rejects(act('task', { worker: 'QA', key, title: 'Wrong' }), /different action/)
  gate.resolve({ thread: { id: 'copy' } })
  assert.deepEqual(await forks, [key, key])
  assert.equal(c.inflight.size, 0)
  const reopened = new Coordinator(db, client)
  const send = (fields) => reopened.action({ type: 'worker', project: p.id, ...fields })
  await assert.rejects(send(wrong), /different action/)
  await assert.rejects(send({ ...request, fork: 'QA' }), /different action/)
  assert.equal(await send(request), key)
  assert.equal(count, 1)
  assert.equal(db.load()[0].workers.length, 3)
})

test('a delayed name change cannot replace a newly enrolled teammate with that name', async (t) => {
  const { p, act, client, db } = fixture(t)
  const gate = Promise.withResolvers()
  client.rpc = () => gate.promise
  const rename = act('editWorker', { id: 'QA', name: 'Rin', role: 'QA' })
  await act('worker', { name: 'Rin', role: 'Reviewer' })
  gate.resolve({})
  await assert.rejects(rename, /name already exists/)
  assert.deepEqual(
    p.workers.map((w) => w.name),
    ['Lead', 'QA', 'Rin'],
  )
  assert.deepEqual(
    db.load()[0].workers.map((w) => w.name),
    ['Lead', 'QA', 'Rin'],
  )
})
