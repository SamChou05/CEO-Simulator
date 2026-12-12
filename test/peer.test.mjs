import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function client() {
  const fake = new EventEmitter()
  fake.online = fake.signedIn = true
  fake.rpc = async (method, args) => {
    if (method === 'thread/start' || method === 'thread/resume')
      return { thread: { id: args.threadId || id() } }
    if (method === 'turn/start') return { turn: { id: id() } }
    return {}
  }
  return fake
}

for (const scenario of ['failed turn', 'restart', 'failed dedicated delivery']) {
  test('unanswered peer question survives a ' + scenario, async (t) => {
    const db = new Store(':memory:')
    t.after(() => db.close())
    let c = new Coordinator(db, client(), undefined, {
      observeCheckout: () => ({ branch: 'mock', dirty: false }),
    })
    const project = await c.action({ type: 'open', key: id(), cwd: temporaryRepository(t) })
    const act = (type, data) => c.action({ type, project, key: id(), ...data })
    const sender = await act('worker', { name: 'UI', role: 'Frontend' })
    const recipient = await act('worker', { name: 'API', role: 'Backend' })
    const assignment = await act('task', { worker: sender, title: 'Integrate API' })
    const dedicated = scenario === 'failed dedicated delivery'
    if (!dedicated) await act('task', { worker: recipient, title: 'Implement API' })
    await flush()
    let p = c.projects.find((x) => x.id === project)
    const [a, b] = p.workers
    const question = c.post(p, { kind: 'question', text: 'What is the endpoint?', to: recipient }, sender)
    await flush()
    assert.equal(p.messages[0].state, 'received')
    assert.equal(p.messages[0].attempt, b.run.key)
    await c.finish(p, a, { status: 'completed' })
    assert.equal(p.tasks[0].status, 'waiting')
    assert.ok(p.events.some((e) => e.ref === assignment && e.text === 'Waiting for a reply from API'))

    if (scenario === 'restart') {
      c = new Coordinator(db, client(), undefined, {
        observeCheckout: () => ({ branch: 'mock', dirty: false }),
      })
      p = c.projects.find((x) => x.id === project)
    } else await c.finish(p, b, { status: 'failed' })

    const failure = p.issues.find((i) => i.worker === recipient)
    assert.equal(failure.kind, scenario === 'restart' ? 'interrupted' : 'failed')
    assert.equal(p.issues.filter((i) => i.message === question).length, 1)
    await act('resolve', { id: failure.id, answer: 'Dismiss' })
    if (dedicated) {
      assert.equal(p.tasks[0].status, 'interrupted')
      assert.ok(p.messages[0].dismissed)
      return
    }
    const pending = p.issues.filter((i) => !i.closed)
    assert.equal(pending.length, 1)
    assert.equal(pending[0].worker, sender)
    assert.equal(pending[0].message, question)
    assert.ok(pending[0].peerQuestion)
    await act('resolve', { id: pending[0].id, answer: '/session' })
    await flush()
    assert.equal(p.workers[0].run.task, assignment)
    assert.equal(p.messages[1].state, 'acted')
    assert.equal(p.messages[0].replyTo, question)
    assert.equal(p.messages[0].state, 'received')
    assert.equal(p.issues.filter((i) => !i.closed).length, 0)
  })
}
