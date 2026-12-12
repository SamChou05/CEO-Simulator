import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

// Use the real queue and ledger, with no checkout, provider or on-disk state.
function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Audit', '/fixture', 'main')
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
    if (client.rejectNext) {
      client.rejectNext = false
      throw new Error('Lost turn/start response')
    }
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
  const finish = async (w, status = 'completed') => {
    await c.finish(p, w, { id: w.run.turn, status })
    await flush()
  }
  const usage = () => c.snapshot().projects[0].usage
  return { db, starts, client, c, p, act, finish, usage }
}

test('mission stages keep independent totals through delegate retries, cancellation and repeated renewals', async (t) => {
  const { db, starts, client, c, p, act, finish, usage } = fixture(t)
  const [lead, docs, web, qa] = p.workers
  const plan = {
    missionId: 'release',
    goal: 'Prepare a release',
    steps: [
      { id: 'plan', title: 'Plan', worker: lead.id, deps: [] },
      { id: 'docs', title: 'Document', worker: docs.id, deps: [] },
      { id: 'verify', title: 'Verify', worker: qa.id, deps: ['plan', 'docs'] },
    ],
  }
  await act('usageLimits', { concurrent: 2, turns: 1, peer: 0 })
  await act('launchMission', plan)
  const root = 'task:mission:release:plan'
  const child = c.agent(p, lead, 'relay_delegate', { to: web.id, goal: 'Check Web' }).task
  await finish(lead)
  await finish(docs)
  assert.equal(usage().waits[0].task, child)

  client.rejectNext = true
  const first = { key: id(), root, total: 1 }
  await act('usageRenew', first)
  await act('resume', { id: child })
  // A transport replay and a fresh request with a stale total must both
  // leave the second hold intact.
  await act('usageRenew', first)
  await assert.rejects(act('usageRenew', { root, total: 1 }), /budget has changed/)
  assert.equal(usage().waits[0].task, child)
  assert.deepEqual(starts, ['Lead', 'Docs', 'Web'])

  await act('usageRenew', { root, total: 2 })
  await act('cancel', { id: child })
  await finish(web, 'interrupted')
  assert.equal(usage().waits[0].task, 'mission:release:plan')
  await act('usageRenew', { root, total: 3 })
  await finish(lead)
  await finish(qa)
  await act('launchMission', plan)
  assert.deepEqual(starts, ['Lead', 'Docs', 'Web', 'Web', 'Lead', 'QA'])
  assert.deepEqual(db.load()[0].usage.roots, {
    [root]: { total: 4, turns: 1, peer: 0 },
    'task:mission:release:docs': { total: 1, turns: 1, peer: 0 },
    'task:mission:release:verify': { total: 1, turns: 1, peer: 0 },
  })
  assert.deepEqual(usage().waits, [])
})

test('Inbox Resume keeps an unconfirmed peer reply on its original budget until renewed', async (t) => {
  const { starts, client, c, p, act, finish, usage } = fixture(t)
  const [lead, docs] = p.workers
  await act('usageLimits', { concurrent: 1, turns: 0, peer: 1 })
  const task = await act('task', { worker: lead.id, title: 'Plan changes' })
  const root = 'task:' + task
  c.agent(p, lead, 'relay_send', { kind: 'question', to: docs.id, text: 'Which version?' })
  await finish(lead)
  docs.run.output = 'Use version two.'
  await finish(docs)
  const [reply] = p.messages
  assert.equal(usage().waits[0].message, reply.id)

  client.rejectNext = true
  await act('usageRenew', { root, total: 2 })
  const failure = p.issues.find((i) => i.kind === 'failed' && i.message === reply.id)
  await act('resolve', { id: failure.id, answer: 'Resume' })
  assert.equal(reply.state, 'sent')
  assert.equal(usage().waits[0].kind, 'peer')
  assert.equal(usage().waits[0].message, reply.id)
  assert.equal(usage().roots[0].total, 3)

  await act('usageRenew', { root, total: 3 })
  assert.equal(lead.run.task, task)
  assert.equal(lead.run.delivery, reply.id)
  await finish(lead)
  assert.equal(reply.state, 'received')
  assert.deepEqual(starts, ['Lead', 'Docs', 'Lead', 'Lead'])
  assert.deepEqual(usage().roots, [{ root, task, total: 4, turns: 1, peer: 1 }])
})
