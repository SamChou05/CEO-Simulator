import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Team', '/fixture', 'main')
  project.workers = [
    ['source', 'Sender'],
    ['target', 'Recipient'],
    ['other-a', 'Source'],
    ['other-b', 'Target'],
  ].map(([id, name]) => ({ id, name, codex: id, chat: [] }))
  db.save(project)
  const calls = []
  function restart() {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, args) => {
      calls.push([method, args.threadId])
      return { turn: { id: id() } }
    }
    const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
    return c
  }
  const c = restart()
  const p = c.projects[0]
  const act = (a) => c.action({ project: p.id, key: id(), ...a })
  async function rejected(a) {
    db.save(p)
    const before = structuredClone(p)
    const stored = db.load()
    const history = db.history(p)
    await assert.rejects(act(a), /sender or recipient|Thread not found|active thread|Question is not open/i)
    await flush()
    assert.deepEqual(calls, [])
    assert.deepEqual(p, before)
    assert.deepEqual(db.load(), stored)
    assert.deepEqual(db.history(p), history)
  }
  return { c, db, p, calls, act, rejected, restart }
}

const send = {
  type: 'message',
  exactAddress: true,
  from: 'source',
  to: 'target',
  kind: 'message',
  text: 'Private findings',
}

for (const missing of ['target', 'source']) {
  test('a stale ' + missing + ' ID cannot be replaced by a display name', async (t) => {
    const { p, rejected } = fixture(t)
    p.workers = p.workers.filter((w) => w.id !== missing)
    await rejected(send)
    await rejected({ ...send, kind: 'handoff', remaining: 'Review' })
    if (missing === 'target') await rejected({ ...send, from: undefined })
  })

  test('a peer answer requires the original ' + missing + ' in both receipt and Inbox', async (t) => {
    const { p, rejected } = fixture(t)
    p.messages.push({
      id: 'asked',
      kind: 'question',
      from: 'source',
      to: 'target',
      text: 'Ready?',
      at: 1,
      state: 'received',
    })
    p.workers = p.workers.filter((w) => w.id !== missing)
    await rejected({ type: 'ack', id: 'asked', result: 'Private reply' })
    p.issues.push({
      id: 'decision',
      worker: 'source',
      message: 'asked',
      kind: 'question',
      peerQuestion: true,
      title: 'Ready?',
      at: 2,
    })
    await rejected({ type: 'resolve', id: 'decision', answer: 'Private reply' })
  })
}

test('exact delivery wins over names and replays after removal and restart', async (t) => {
  const { p, db, act, restart, calls } = fixture(t)
  const request = { ...send, key: id(), project: p.id, defer: true }
  assert.equal(await act(request), request.key)
  assert.equal(p.messages[0].from, 'source')
  assert.equal(p.messages[0].to, 'target')
  p.workers = p.workers.filter((w) => w.id !== 'target')
  db.save(p)
  const next = restart()
  assert.equal(await next.action(request), request.key)
  await assert.rejects(next.action({ ...request, to: 'other-b' }), /another message/)
  assert.equal(next.projects[0].messages.length, 1)
  assert.deepEqual(calls, [])
})

test('an unrelated message ID or unbound legacy receipt cannot confirm an exact send', async (t) => {
  const { p, act, calls } = fixture(t)
  const request = { ...send, key: id() }
  p.messages.push({
    id: request.key,
    kind: 'message',
    from: 'source',
    to: 'other-b',
    text: 'Unrelated',
    at: 1,
    state: 'acted',
  })
  await assert.rejects(act(request), /new request key/)
  p.calls['action:' + request.key] = { result: request.key }
  await assert.rejects(act(request), /cannot confirm/)
  assert.equal(p.messages.length, 1)
  assert.deepEqual(calls, [])
})

test('manual name addressing and relay_send still resolve intentional names', async (t) => {
  const { c, p, act } = fixture(t)
  const named = { to: 'recipient', kind: 'message', text: 'Ready', defer: true }
  await act({ type: 'message', from: 'sender', ...named })
  c.agent(p, p.workers[0], 'relay_send', named)
  assert.deepEqual(
    p.messages.map((m) => [m.from, m.to]),
    [
      ['source', 'target'],
      ['source', 'target'],
    ],
  )
})

test('the composer submits the exact IDs even if the roster changes before delivery', async (t) => {
  const browser = await detailsPage(t)
  if (!browser) return
  const { page, errors } = browser
  const { p, rejected } = fixture(t)
  await page.evaluate(
    (windowArgs) => window.show(windowArgs),
    [p, { kind: 'message', worker: 'source', source: 'target' }],
  )
  await page.locator('textarea[name=text]').fill(send.text)
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  const [{ type, data }] = await page.evaluate(() => window.events)
  assert.equal(type, 'message')
  assert.equal(data.exactAddress, true)
  assert.equal(data.from, 'source')
  assert.equal(data.to, 'target')
  p.workers = p.workers.filter((w) => w.id !== 'target')
  await rejected({ type, ...data })
  assert.deepEqual(errors, [])
})
