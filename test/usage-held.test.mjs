import { questionSource } from '../server/message-source.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Held work', '/fixture', 'main')
  project.workers = ['Lead', 'Docs', 'Web', 'QA'].map((name) => ({
    id: name,
    name,
    role: name,
    lead: name === 'Lead',
    chat: [],
  }))
  db.save(project)
  const starts = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, args) => {
    if (method !== 'turn/start') return {}
    starts.push(args.threadId)
    return { turn: { id: id() } }
  }
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async (_, w) => {
    w.codex = w.id
  }
  const p = c.projects[0]
  const act = async (type, args) => {
    const result = await c.action({ type, project: p.id, key: id(), ...args })
    await flush()
    return result
  }
  const finish = async (w, output) => {
    w.run.output = output
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const snapshot = () => c.snapshot().projects[0]
  const inbox = () => snapshot().issues.filter((i) => i.kind === 'budget')
  return { c, p, act, finish, starts, snapshot, inbox }
}

test('a parked reply does not hide the next eligible message or consume its renewal', async (t) => {
  const { c, p, act, finish, starts, snapshot, inbox } = fixture(t)
  const [lead, docs, web, qa] = p.workers
  await act('usageLimits', { concurrent: 1, turns: 0, peer: 0 })
  const plan = await act('task', { worker: lead.id, title: 'Coordinate the release' })
  for (const to of [docs.id, web.id])
    c.agent(p, lead, 'relay_send', { kind: 'question', to, text: 'Ready to release?' })
  await finish(lead)
  await finish(docs, 'Docs ready.')
  const [parked] = p.messages
  assert.equal(parked.resume, plan)
  assert.equal(p.tasks[0].status, 'waiting')

  // Web is still answering. QA's unrelated message can run first.
  await act('usageLimits', {
    expectedRevision: snapshot().usage.limitRevision,
    concurrent: 2,
    turns: 1,
    peer: 0,
  })
  const qaTask = await act('task', { worker: qa.id, title: 'Review the test plan' })
  const { message } = c.agent(p, qa, 'relay_send', { kind: 'message', to: lead.id, text: 'Test plan ready.' })
  await finish(qa)
  const root = 'task:' + qaTask
  const { waits } = snapshot().usage
  assert.equal(waits.length, 1)
  assert.equal(waits[0].message, message)
  assert.equal(waits[0].root, root)
  assert.equal(waits[0].kind, 'turns')
  assert.deepEqual(
    inbox().map((i) => [i.worker, i.id]),
    [[lead.id, 'budget:' + root]],
  )
  await act('usageRenew', { root, total: 1 })
  assert.deepEqual(starts, ['Lead', 'Docs', 'Web', 'QA', 'Lead'])
  assert.equal(lead.run.delivery, message)
  assert.equal(lead.run.task, undefined)
  assert.equal(p.messages.find((m) => m.id === message).state, 'received')
  assert.equal(parked.state, 'sent')
  assert.equal(parked.attempt, undefined)
  assert.equal(p.tasks[0].status, 'waiting')
  assert.deepEqual(inbox(), [])
})

test('an outstanding manual question suspends a task-only hold until its answer is delivered', async (t) => {
  const { c, p, act, finish, starts, snapshot, inbox } = fixture(t)
  const [lead, docs, web] = p.workers
  await act('usageLimits', { concurrent: 1, turns: 2, peer: 0 })
  const plan = await act('task', { worker: lead.id, title: 'Plan the change' })
  c.agent(p, lead, 'relay_delegate', { to: docs.id, goal: 'Update the docs' })
  const { task } = c.agent(p, lead, 'relay_delegate', { to: web.id, goal: 'Update the website' })
  await finish(lead)
  await finish(docs)
  const renewal = { root: 'task:' + plan, total: 2 }
  assert.equal(snapshot().usage.waits[0].task, task)
  assert.equal(inbox().length, 1)

  const question = await act('message', {
    from: web.id,
    to: docs.id,
    kind: 'question',
    text: 'Which URL?',
    expectedSource: questionSource(p, web.id),
  })
  assert.equal(docs.run.delivery, question)
  assert.deepEqual(snapshot().usage.waits, [])
  assert.deepEqual(inbox(), [])
  await assert.rejects(act('usageRenew', renewal), /budget has changed/)
  await finish(docs, '/docs')
  assert.equal(p.messages.find((m) => m.id === web.run.delivery).replyTo, question)
  await finish(web)
  assert.equal(snapshot().usage.waits[0].task, task)
  assert.deepEqual(
    inbox().map((i) => i.worker),
    [web.id],
  )
  await act('usageRenew', renewal)
  assert.equal(web.run.task, task)
  assert.deepEqual(starts, ['Lead', 'Docs', 'Docs', 'Web', 'Web'])
})
