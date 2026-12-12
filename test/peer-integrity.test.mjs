import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Peers', '/fixture', 'main')
  project.workers = ['A', 'B', 'C'].map((name) => ({ name, id: name, codex: name, chat: [] }))
  db.save(project)
  const starts = []
  let c, p, client
  const restart = () => {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, args) => {
      if (method === 'turn/steer') return client.steer
      if (method !== 'turn/start') return {}
      starts.push(args)
      if (client.rejectNext) {
        client.rejectNext = false
        throw new Error('Lost confirmation')
      }
      return { turn: { id: id() } }
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    p = c.projects[0]
    client.emit('ready')
  }
  restart()
  const worker = (name) => p.workers.find((w) => w.id === name)
  const act = async (type, args) => {
    const result = await c.action({ project: p.id, type, key: id(), ...args })
    await flush()
    return result
  }
  const assign = (name) => act('task', { worker: name, title: 'Build ' + name })
  const ask = async (to = 'B') => {
    const { message } = c.agent(p, worker('A'), 'relay_send', { to, kind: 'question', text: 'Which field?' })
    await flush()
    return message
  }
  const finish = async (name, status = 'completed', text) => {
    const w = worker(name)
    w.run.output = text
    await c.finish(p, w, { id: w.run.turn, status })
    await flush()
  }
  return {
    act,
    assign,
    ask,
    worker,
    finish,
    starts,
    restart,
    get p() {
      return p
    },
    get client() {
      return client
    },
    get usage() {
      return c.snapshot().projects[0].usage
    },
  }
}

for (const answer of ['Dismiss', 'Resume']) {
  test('an answer to a failed sender cannot run without its assignment after Inbox ' + answer, async (t) => {
    const f = fixture(t)
    await f.act('usageLimits', { concurrent: 1, turns: 0, peer: 0 })
    const task = await f.assign('A')
    const question = await f.ask()
    await f.finish('A', 'failed')
    await f.finish('B', 'completed', 'Use displayName.')
    const [reply] = f.p.messages
    assert.equal(reply.replyTo, question)
    assert.equal(reply.resume, task)
    assert.equal(reply.state, 'sent')
    const issue = f.p.issues.find((i) => i.task === task)
    await f.act('resolve', { id: issue.id, answer })
    if (answer === 'Dismiss') {
      f.restart()
      await flush()
      assert.equal(f.starts.length, 2)
      assert.equal(f.p.messages[0].state, 'sent')
      await f.act('resume', { id: task })
    }
    assert.equal(f.worker('A').run.task, task)
    assert.equal(f.worker('A').run.delivery, reply.id)
    assert.match(f.starts[2].input[0].text, /displayName/)
    assert.equal(f.p.messages[0].state, 'received')
    await f.finish('A')
    assert.equal(f.p.tasks[0].status, 'completed')
    assert.deepEqual(
      f.starts.map((x) => x.threadId),
      ['A', 'B', 'A'],
    )
  })
}

test('Task Resume retains a failed peer reply across restart and honors the same allowance as Inbox Resume', async (t) => {
  const f = fixture(t)
  await f.act('usageLimits', { concurrent: 1, turns: 0, peer: 1 })
  const task = await f.assign('A')
  const root = 'task:' + task
  await f.ask()
  await f.finish('A')
  await f.finish('B', 'completed', 'Use displayName.')
  const reply = f.p.messages[0].id
  f.client.rejectNext = true
  await f.act('usageRenew', { root, total: 2 })
  assert.equal(f.p.messages[0].failed, true)
  f.restart()
  const retry = { id: task, key: id() }
  await f.act('resume', retry)
  await f.act('resume', retry)
  assert.equal(f.starts.length, 3)
  assert.equal(f.p.messages[0].state, 'sent')
  assert.ok(!f.p.messages[0].dismissed)
  assert.equal(f.usage.waits[0].kind, 'peer')
  assert.equal(f.usage.waits[0].message, reply)
  await f.act('usageRenew', { root, total: 3 })
  assert.equal(f.worker('A').run.task, task)
  assert.equal(f.worker('A').run.delivery, reply)
  assert.equal(f.p.messages[0].state, 'received')
  assert.equal(f.worker('A').chat.filter((m) => m.id === reply).length, 1)
  await f.finish('A')
  assert.equal(f.starts.length, 4)
  assert.equal(f.usage.roots[0].total, 4)
})

test('retry while another worker is answering preserves the question and a later prerequisite', async (t) => {
  const f = fixture(t)
  const prerequisite = await f.assign('C')
  const task = await f.assign('A')
  const question = await f.ask()
  await f.finish('A', 'failed')
  await f.act('resume', { id: task })
  assert.equal(f.starts.length, 3)
  assert.equal(f.p.tasks[1].status, 'waiting')
  await f.act('editTask', { id: task, title: 'Use the field', worker: 'A', deps: [prerequisite] })
  await f.finish('B', 'completed', 'Use displayName.')
  const [reply, source] = f.p.messages
  assert.equal(source.id, question)
  assert.equal(source.state, 'acted')
  assert.equal(reply.state, 'sent')
  assert.equal(f.starts.length, 3)
  await f.finish('C')
  assert.equal(f.worker('A').run.task, task)
  assert.equal(f.worker('A').run.delivery, reply.id)
  assert.equal(f.starts.length, 4)
})
