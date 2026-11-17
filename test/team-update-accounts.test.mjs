import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Team', temporaryRepository(t), 'main')
  const recipients = [
    { id: 'a', name: 'Ada', role: 'Docs' },
    { id: 'b', name: 'Ben', role: 'API' },
  ]
  // Either connection would accept the same native thread ID.
  project.workers = [
    { ...recipients[0], chat: [], codex: 'same' },
    { ...recipients[1], chat: [], codex: 'acct:work:c2FtZQ', accountId: 'work' },
  ]
  db.save(project)
  const update = { type: 'sendUpdate', project: project.id, key: id(), recipients, text: 'Review the API.' }
  const calls = []
  async function boot(mode) {
    function profile(account) {
      const work = account === 'work'
      const client = Object.assign(new EventEmitter(), {
        provider: work && mode === 'recycled' ? 'claude' : 'codex',
        online: !work || mode !== 'offline',
        signedIn: !work || mode !== 'signed-out',
        accountChanged: work && mode === 'changed',
        async rpc(method, params) {
          calls.push({ account, method, params })
          if (method === 'thread/resume') return { thread: { id: params.threadId, status: { type: 'idle' } } }
          if (method === 'thread/name/set') return {}
          if (method === 'turn/start') return { turn: { id: id(), status: 'inProgress' } }
          throw Error(method)
        },
      })
      return { id: account, name: account, client }
    }
    const profiles = [profile('default')]
    if (mode !== 'missing') profiles.push(profile('work'))
    const pool = new CodexPool(profiles)
    const c = new Coordinator(db, pool, undefined, { observeCheckout: () => ({ dirty: false }) })
    profiles[0].client.emit('ready')
    await flush()
    return { c, p: c.projects[0], send: () => c.action(update), work: profiles[1]?.client }
  }
  return { boot, calls, db }
}

test('a stale team review with one unavailable recipient writes no copies or receipt', async (t) => {
  const { boot, calls, db } = fixture(t)
  for (const [mode, reason] of [
    ['missing', /Ben.*unavailable/i],
    ['recycled', /Ben.*provider/i],
    ['changed', /Ben.*sign-in/i],
    ['wrong thread', /Ben.*thread/i],
  ]) {
    const { p, send } = await boot(mode)
    if (mode === 'wrong thread') p.workers[1].codex = 'same'
    const before = db.load()
    await assert.rejects(send(), reason)
    assert.deepEqual(db.load(), before)
    assert.deepEqual(p.messages, [])
    assert.deepEqual(calls, [])
  }
  const { send } = await boot('signed-out')
  assert.ok(await send())
  assert.equal(db.load()[0].messages.length, 2)
})

test('team receipts replay across unavailable profiles, but only the original profile receives its copy', async (t) => {
  const { boot, calls } = fixture(t)
  const { c, p, send } = await boot('offline')
  const receipt = await send()
  const message = p.messages.find((m) => m.to === 'b')
  const act = (type, fields) => c.action({ type, project: p.id, key: id(), ...fields })
  await assert.rejects(act('editWorker', { id: 'b', accountId: 'default' }), /account/i)
  await assert.rejects(act('editWorker', { id: 'b', provider: 'claude' }), /provider/i)
  await assert.rejects(act('worker', { key: 'b', name: 'Other', role: 'QA' }), /already exists/i)
  await assert.rejects(act('archive', { id: 'b' }), /outstanding messages/i)
  await act('task', { worker: 'b', title: 'Check the API' })
  await flush()
  for (const mode of ['missing', 'recycled', 'changed', 'signed-out']) {
    const next = await boot(mode)
    assert.equal(await next.send(), receipt)
    assert.equal(next.p.messages.length, 2)
    assert.equal(next.p.messages.find((m) => m.id === message.id).state, 'sent')
    assert.deepEqual(calls, [])
  }
  const restored = await boot('restored')
  const starts = calls.filter(({ method }) => method === 'turn/start')
  assert.equal(starts.length, 1)
  assert.equal(starts[0].account, 'work')
  assert.equal(starts[0].params.threadId, 'same')
  assert.deepEqual(JSON.parse(groupText(starts[0].params.additionalContext, 'relayDeferred')), [
    { id: message.id, kind: 'message', from: 'You', text: message.text },
  ])
  assert.equal(restored.p.messages.find((m) => m.id === message.id).state, 'received')
  assert.equal(restored.p.messages.find((m) => m.id === receipt).state, 'sent')
})

test('a login hold during checkout inspection keeps a queued team copy out of the turn', async (t) => {
  const { boot, calls } = fixture(t)
  const { c, p, send, work } = await boot()
  await send()
  const checkout = Promise.withResolvers()
  const inspect = t.mock.method(c, 'observeCheckout', () => checkout.promise)
  await c.action({ type: 'task', key: id(), project: p.id, worker: 'b', title: 'Check the API' })
  await flush()
  assert.equal(inspect.mock.callCount(), 1)
  work.accountChanged = true
  checkout.resolve({ dirty: false })
  await flush()
  assert.equal(
    calls.some(({ method }) => method.startsWith('turn/')),
    false,
  )
  assert.equal(p.tasks[0].status, 'queued')
  const copy = p.messages.find((m) => m.to === 'b')
  assert.equal(copy.state, 'sent')
  assert.equal(copy.attempt, undefined)
  work.accountChanged = false
  work.emit('accountChanged', true)
  await flush()
  assert.equal(copy.state, 'received')
  assert.equal(calls.filter(({ method }) => method === 'turn/start').length, 1)
})
