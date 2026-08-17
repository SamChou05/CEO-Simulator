import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Queue', '/fixture', 'main')
  project.workers = ['A', 'B', 'C'].map((name) => ({ id: name, codex: name, name, chat: [] }))
  db.save(project)
  const starts = []
  let c, p, client
  const restart = () => {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method !== 'turn/start') return {}
      starts.push(p.workers.find((w) => w.id === params.threadId).run.task)
      return { turn: { id: id() } }
    }
    c = new Coordinator(db, client, undefined, {
      observeCheckout: () => ({ branch: 'main', revision: 'a'.repeat(40), dirty: false }),
    })
    c.bind = async () => {}
    p = c.projects[0]
    client.emit('ready')
  }
  restart()
  const act = async (type, args) => {
    const result = await c.action({ type, key: id(), project: p.id, ...args })
    await flush()
    return result
  }
  const assign = (worker, title, extra) => act('task', { worker, title, ...extra })
  const view = () => c.snapshot().projects[0]
  const move = (type, selected) => ({
    type,
    key: id(),
    worker: 'A',
    id: selected,
    ...(type === 'moveQueued' && {
      position: 1,
      expectedQueue: view()
        .tasks.filter((t) => t.worker === 'A' && t.status === 'queued')
        .map((t) => [t.id, t.assignmentVersion]),
    }),
  })
  await act('usageLimits', { concurrent: 1, turns: 1, peer: 0 })
  return {
    db,
    starts,
    restart,
    act,
    assign,
    move,
    view,
    get p() {
      return p
    },
    async finish(name) {
      const w = p.workers.find((w) => w.id === name)
      await c.finish(p, w, { id: w.run.turn, status: 'completed' })
      await flush()
    },
    reject(table, when = '1') {
      db.db.exec(`CREATE TEMP TRIGGER reject_change BEFORE INSERT ON ${table}
        WHEN ${when} BEGIN SELECT RAISE(ABORT, 'rejected change'); END`)
    },
    async reconnect() {
      db.db.exec('DROP TRIGGER reject_change')
      client.emit('ready')
      await flush()
    },
  }
}

for (const type of ['prioritize', 'moveQueued']) {
  test('a rejected ' + type + ' cannot redirect the next charged turn', async (t) => {
    const f = await fixture(t)
    const busy = await f.assign('C', 'In progress')
    const first = await f.assign('A', 'Next')
    const second = await f.assign('A', 'Proposed priority')
    const request = f.move(type, second)
    const waits = f.view().usage.waits
    assert.equal(waits[0].task, first)
    f.reject('history')
    await assert.rejects(f.act(type, request), /rejected change/)
    await f.reconnect()
    await f.finish('C')
    assert.deepEqual(f.starts, [busy, first])
    assert.equal(f.p.usage.roots['task:' + second], undefined)
    assert.equal(f.p.usage.roots['task:' + first].turns, 1)
    assert.equal(f.p.calls['action:' + request.key], undefined)
    assert.deepEqual(
      f.db.history(f.p).filter((e) => e.text.startsWith('Moved ')),
      [],
    )
    assert.deepEqual(
      f.p.events.filter((e) => e.text.startsWith('Moved ')),
      [],
    )
  })

  test(
    type + ' commits the reviewed order and receipt together, preserving active and unrelated rows',
    async (t) => {
      const f = await fixture(t)
      const live = await f.assign('C', 'In progress')
      const first = await f.assign('A', 'First')
      const other = await f.assign('B', 'Other queue')
      const blocked = await f.assign('A', 'Dependent', { deps: [first] })
      const second = await f.assign('A', 'Second')
      const request = f.move(type, second)
      const rows = [...f.p.tasks]
      const run = f.p.workers[2].run
      const stored = f.db.load()
      const prior = structuredClone(f.p)
      const history = f.db.history(f.p)
      const op = 'action:' + request.key
      f.reject('projects', `json_type(NEW.data, '$.calls."${op}"') IS NOT NULL`)
      await assert.rejects(f.act(type, request), /rejected change/)
      await f.reconnect()
      assert.deepEqual(f.p, prior)
      assert.deepEqual(f.db.load(), stored)
      assert.deepEqual(f.db.history(f.p), history)
      await assert.rejects(f.act(type, { ...request, worker: 'B' }), /changed owners/)
      await Promise.all([f.act(type, request), f.act(type, request)])
      const order = [live, second, other, blocked, first]
      assert.deepEqual(
        f.p.tasks.map((row) => row.id),
        order,
      )
      for (const row of rows)
        assert.equal(
          f.p.tasks.find((r) => r.id === row.id),
          row,
        )
      assert.equal(f.p.workers[2].run, run)
      assert.equal(rows[3].status, 'waiting')
      assert.equal(f.view().usage.waits.find((w) => w.worker === 'A').task, second)
      assert.ok(f.db.load()[0].calls[op])
      await f.act('pause', { paused: true })
      await f.finish('C')
      f.restart()
      await f.act(type, request)
      assert.deepEqual(
        f.p.tasks.map((row) => row.id),
        order,
      )
      assert.equal(f.db.history(f.p).filter((e) => e.text.startsWith('Moved ')).length, 1)
      await f.act('pause', { paused: false })
      assert.deepEqual(f.starts, [live, second])
      assert.equal(f.p.usage.roots['task:' + second].turns, 1)
      assert.equal(f.p.usage.roots['task:' + first], undefined)
    },
  )
}

test('a rejected no-op has no receipt and a committed no-op cannot override a later reorder', async (t) => {
  const f = await fixture(t)
  await f.act('pause', { paused: true })
  const first = await f.assign('A', 'First')
  const next = await f.assign('A', 'Next')
  const request = f.move('prioritize', first)
  f.reject('projects')
  await assert.rejects(f.act('prioritize', request), /rejected change/)
  await f.reconnect()
  assert.equal(f.p.calls['action:' + request.key], undefined)
  await f.act('prioritize', request)
  await f.act('prioritize', f.move('prioritize', next))
  f.restart()
  await f.act('prioritize', request)
  assert.equal(f.p.tasks[0].id, next)
  assert.equal(f.db.history(f.p).filter((e) => e.text.startsWith('Moved ')).length, 1)
})

test('a rejected code recheck cannot consume capacity or clear its reason on reconnect', async (t) => {
  const f = await fixture(t)
  const source = await f.assign('A', 'Produce a commit')
  const task = await f.assign('B', 'Verify', { deps: [source], codeDeps: [source] })
  await f.finish('A')
  const row = f.p.tasks[1]
  assert.match(row.waitReason, /new commit/)
  const busy = await f.assign('C', 'Other work')
  const request = { task, key: id() }
  const before = structuredClone(f.p)
  const saved = f.db.load()
  // A receipt-specific failure must have the same effect as failing the
  // very first write, even if a turn could have taken an available slot.
  for (const when of ['1', `json_type(NEW.data, '$.calls."action:${request.key}"') IS NOT NULL`]) {
    f.reject('projects', when)
    await assert.rejects(f.act('recheck', request), /rejected change/)
    await f.reconnect()
    assert.deepEqual(f.view().usage.waits, [])
    assert.deepEqual(f.p, before)
    assert.deepEqual(f.db.load(), saved)
  }
  assert.equal(await f.act('recheck', request), task)
  assert.equal(f.p.tasks[1], row)
  assert.equal(row.status, 'queued')
  assert.equal(row.waitReason, undefined)
  assert.equal(f.view().usage.waits[0].task, task)
  await f.finish('C')
  assert.equal(row.status, 'waiting')
  assert.match(row.waitReason, /new commit/)
  const history = f.db.history(f.p)
  f.restart()
  assert.equal(await f.act('recheck', request), task)
  assert.deepEqual(f.db.history(f.p), history)
  assert.deepEqual(f.starts, [source, busy])
  assert.equal(f.p.usage.roots['task:' + task], undefined)
})
