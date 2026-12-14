import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

test('subthreads persist their parent without copying history, while forks keep the source conversation', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Atlas', '/fixture/atlas', 'main')
  seed.workers.push({
    id: 'qa',
    name: 'Morgan',
    role: 'Engineer',
    skin: 0,
    chat: [{ role: 'user', text: 'private', at: 1 }],
  })
  db.save(seed)
  const relay = new Coordinator(
    db,
    Object.assign(new EventEmitter(), { online: true, signedIn: true }),
    undefined,
    { observeCheckout: () => ({ branch: 'main', dirty: false }) },
  )
  const [p] = relay.projects
  const create = (name, extra) =>
    relay.action({
      type: 'worker',
      project: p.id,
      key: id(),
      role: 'Engineer',
      name,
      isolated: false,
      ...extra,
    })
  const child = await create('Test', { parentThread: 'qa' })
  const grandchild = await create('Coverage', { parentThread: child })
  const fork = await create('Branch', { fork: 'qa' })
  const saved = (key) => db.load()[0].workers.find((w) => w.id === key)
  assert.equal(saved(child).parentThread, 'qa')
  assert.deepEqual(saved(child).chat, [])
  assert.equal(saved(grandchild).parentThread, child)
  assert.equal(saved(fork).parentThread, 'qa')
  assert.deepEqual(saved(fork).chat, saved('qa').chat)
  await assert.rejects(create('Unknown', { parentThread: 'other' }), /active parent/)
  await assert.rejects(create('Conflict', { parentThread: child, fork: 'qa' }), /active parent/)
  p.workers.find((w) => w.id === 'qa').archived = true
  await assert.rejects(create('Too late', { parentThread: 'qa' }), /active parent/)
  assert.equal(p.workers.length, 4)
})
