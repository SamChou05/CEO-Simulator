import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t, peers) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Names', '/fixture', 'main')
  project.workers = [{ id: 'lead', name: 'Lead', lead: true }, ...peers].map((w, i) => ({
    ...w,
    codex: 'thread-' + i,
    chat: [],
  }))
  db.save(project)
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  const turns = []
  client.rpc = async (method, args) => {
    if (method.startsWith('turn/')) turns.push([method, args.threadId])
    if (method === 'turn/start') return { turn: { id: id() } }
    return {}
  }
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects
  const [lead] = p.workers
  const action = (type, fields) => c.action({ project: p.id, key: id(), type, ...fields })
  const task = (worker) => action('task', { worker, title: 'Build the contract' })
  const message = (to, from = lead.id) => action('message', { to, from, kind: 'message', text: 'Ready' })
  const tool = async (tool, args) => {
    let reply
    client.answer = (_, value) => (reply = value)
    client.emit('request', {
      id: id(),
      method: 'item/tool/call',
      params: { threadId: lead.codex, turnId: lead.run.turn, callId: id(), tool, arguments: args },
    })
    await flush()
    return reply
  }
  return { c, db, p, turns, task, message, tool }
}

for (const reversed of [false, true]) {
  const order = reversed ? 'reversed' : 'original'
  const ordered = (...peers) => (reversed ? peers.reverse() : peers)

  test('duplicate peer names require an explicit ID · ' + order, async (t) => {
    const { c, db, p, turns, task, message, tool } = fixture(
      t,
      ordered({ id: 'east', name: 'Builder' }, { id: 'west', name: 'BUILDER' }),
    )
    await task('lead')
    await flush()
    const before = db.load()
    const send = (to) => tool('relay_send', { to, kind: 'message', text: 'Ready' })
    assert.equal((await send('Builder')).success, false)
    assert.equal((await tool('relay_delegate', { to: 'builder', goal: 'Build' })).success, false)
    await assert.rejects(message('BUILDER'), /name/i)
    await assert.rejects(message('lead', 'builder'), /name/i)
    await assert.rejects(task('Builder'), /name/i)
    // An in-progress archive must not make the other Builder the implicit target.
    c.archiving.add(p.workers[1])
    await assert.rejects(message('Builder'), /name/i)
    c.archiving.delete(p.workers[1])
    await flush()
    assert.deepEqual(db.load(), before)
    assert.deepEqual(turns, [['turn/start', 'thread-0']])
    assert.equal((await send('west')).success, true)
    assert.deepEqual(
      p.messages.map((m) => m.to),
      ['west'],
    )
    assert.deepEqual(
      p.tasks.map((a) => a.worker),
      ['lead'],
    )
    assert.deepEqual(turns.slice(1), [['turn/start', p.workers.find((w) => w.id === 'west').codex]])
  })

  test('neither a duplicate ID nor its unique display name can route work · ' + order, async (t) => {
    const { p, turns, task, message } = fixture(
      t,
      ordered({ id: 'same', name: 'East' }, { id: 'same', name: 'West' }, { id: 'alias', name: 'same' }),
    )
    for (const key of ['same', 'East', 'west']) {
      await assert.rejects(message(key), /ID/)
      await assert.rejects(task(key), /ID/)
    }
    p.workers.find((w) => w.name === 'West').archived = true
    await assert.rejects(task('East'), /ID/)
    await flush()
    assert.deepEqual([p.messages, p.tasks, p.calls, turns], [[], [], {}, []])
  })
}

test('an exact ID wins over a name, even when it is unavailable', async (t) => {
  const { c, p, task, message, turns } = fixture(t, [
    { id: 'alias', name: 'target' },
    { id: 'target', name: 'Builder' },
    { id: 'old', name: 'Builder', archived: true },
  ])
  const target = p.workers[2]
  c.archiving.add(target)
  await assert.rejects(task('target'), /active thread/)
  c.archiving.delete(target)
  target.archived = true
  await assert.rejects(message('target'), /active thread/)
  target.archived = false
  await task('target')
  await flush()
  assert.equal(p.tasks[0].worker, target.id)
  await message('buILDer')
  await flush()
  assert.equal(p.messages[0].to, target.id)
  assert.deepEqual(turns, [
    ['turn/start', target.codex],
    ['turn/steer', target.codex],
  ])
})

test('malformed keys cannot address a string lookalike', async (t) => {
  const { p, message, task, turns } = fixture(t, [
    ...['null', '7', 'Builder', '[object Object]'].map((name) => ({ id: id(), name })),
    { id: 8, name: 'Legacy' },
  ])
  await assert.rejects(task('Legacy'), /ID/)
  for (const key of [null, 7, ['Builder'], {}]) {
    await assert.rejects(message(key), /active thread/)
    await assert.rejects(task(key), /active thread/)
  }
  await flush()
  assert.deepEqual([p.messages, p.tasks, p.calls, turns], [[], [], {}, []])
})
