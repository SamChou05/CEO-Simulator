import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { messageReceipt } from '../server/message-receipt.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function mailbox(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Mailbox', temporaryRepository(t), 'main')
  // Identical native thread IDs on both profiles. A fallback to Default
  // could appear successful, so count every RPC to both connections.
  project.workers = [
    { id: 'a', name: 'Ada', role: 'Docs', chat: [], codex: 'same' },
    { id: 'b', name: 'Ben', role: 'API', chat: [], accountId: 'work', codex: 'acct:work:c2FtZQ' },
  ]
  db.save(project)
  const calls = []
  async function boot(mode) {
    function entry(account) {
      const client = Object.assign(new EventEmitter(), {
        provider: account === 'work' && mode === 'recycled' ? 'claude' : 'codex',
        online: account === 'default' || mode !== 'offline',
        signedIn: true,
        async rpc(method, params) {
          calls.push([account, method, params.threadId, params.input?.[0]?.text])
          if (method === 'thread/resume') return { thread: { id: params.threadId, status: { type: 'idle' } } }
          if (method === 'thread/name/set' || method === 'turn/steer') return {}
          if (method === 'turn/start') {
            if (mode === 'lost') throw Error('Lost start confirmation')
            return { turn: { id: id(), status: 'inProgress' } }
          }
          throw Error(method)
        },
      })
      return { id: account, name: account, client }
    }
    const entries = [entry('default')]
    if (mode !== 'missing') entries.push(entry('work'))
    const pool = new CodexPool(entries)
    const c = new Coordinator(db, pool, undefined, { observeCheckout: () => ({ dirty: false }) })
    const [p] = c.projects
    const [sender, recipient] = p.workers
    const ready = async () => {
      entries[0].client.emit('ready')
      await flush()
    }
    await ready()
    const send = async (kind) => {
      const { message } = c.agent(p, sender, 'relay_send', {
        kind,
        to: recipient.id,
        text: 'Use the revised schema',
      })
      await flush()
      return message
    }
    const resolve = async (issue, answer, key = id()) => {
      await c.action({ project: p.id, type: 'resolve', key, id: issue, answer })
      await flush()
    }
    const receipt = (message) => messageReceipt(p, sender, { id: message })
    return { c, p, recipient, ready, send, resolve, receipt }
  }
  function deliveries(ids) {
    return calls
      .filter(([, method]) => method.startsWith('turn/'))
      .map(([account, method, thread, text]) => [
        account,
        method,
        thread,
        ids.flatMap((id) => Array(text.split(id).length - 1).fill(id)),
      ])
  }
  return { boot, db, calls, deliveries }
}

for (const loss of ['missing', 'recycled']) {
  test('a ' + loss + ' profile cannot release an unconfirmed handoff through Inbox Resume', async (t) => {
    const { boot, db, calls, deliveries } = mailbox(t)
    const first = await boot('lost')
    const message = await first.send('handoff')
    const issue = first.p.issues.find((i) => i.message === message && !i.closed)
    assert.equal(first.receipt(message).issue, 'failed')
    assert.equal(calls.filter(([, m]) => m === 'turn/start').length, 1)
    calls.length = 0
    const replaced = await boot(loss)
    const before = db.load()
    await assert.rejects(replaced.resolve(issue.id, 'Resume'), /account|provider/i)
    assert.deepEqual(db.load(), before)
    assert.equal(replaced.receipt(message).issue, 'failed')
    assert.deepEqual(calls, [])
    const original = await boot('offline')
    const key = id()
    await original.resolve(issue.id, 'Resume', key)
    assert.deepEqual(calls, [])
    const live = await boot('restored')
    await live.resolve(issue.id, 'Resume', key)
    await live.ready()
    assert.equal(live.receipt(message).state, 'received')
    assert.equal(live.receipt(message).actedAt, undefined)
    assert.equal(live.recipient.run.delivery, message)
    assert.deepEqual(deliveries([message]), [['work', 'turn/start', 'same', [message]]])
  })
}

test('queued peer traffic survives unavailable profiles and only the restored worker can acknowledge it', async (t) => {
  const { boot, calls, deliveries } = mailbox(t)
  const offline = await boot('offline')
  const messages = [await offline.send('message'), await offline.send('handoff')]
  for (const mode of ['missing', 'recycled']) {
    const { p, c, recipient, receipt } = await boot(mode)
    for (const message of messages) {
      assert.equal(receipt(message).state, 'sent')
      assert.equal(receipt(message).receivedAt, undefined)
      assert.throws(
        () => c.agent(p, recipient, 'relay_ack', { id: message, result: 'Premature' }),
        /not awaiting action/,
      )
    }
    assert.deepEqual(calls, [])
  }
  const { c, p, recipient, receipt, ready } = await boot('restored')
  await ready()
  assert.equal(recipient.run.delivery, messages[0])
  for (const message of messages) {
    assert.equal(p.messages.find((m) => m.id === message).attempt, recipient.run.key)
    assert.equal(receipt(message).state, 'received')
    assert.equal(receipt(message).actedAt, undefined)
    c.agent(p, recipient, 'relay_ack', { id: message, result: 'Reviewed' })
    assert.equal(receipt(message).state, 'acted')
  }
  await c.finish(p, recipient, { id: recipient.run.turn, status: 'completed' })
  await flush()
  const reopened = await boot('restored')
  assert.ok(messages.every((key) => reopened.receipt(key).state === 'acted'))
  assert.deepEqual(deliveries(messages), [
    ['work', 'turn/start', 'same', [messages[0]]],
    ['work', 'turn/steer', 'same', [messages[1]]],
  ])
})

test('Dismiss retires an unconfirmed delivery even if the provider changed', async (t) => {
  const { boot, calls } = mailbox(t)
  const lost = await boot('lost')
  const message = await lost.send('handoff')
  const [issue] = lost.p.issues
  calls.length = 0
  const replaced = await boot('recycled')
  await replaced.resolve(issue.id, 'Dismiss')
  const original = await boot('restored')
  const receipt = original.receipt(message)
  assert.equal(receipt.issue, 'dismissed')
  assert.equal(receipt.state, 'sent')
  assert.equal(receipt.receivedAt, undefined)
  assert.equal(receipt.actedAt, undefined)
  assert.deepEqual(calls, [])
})

test('a confirmed receipt cannot be reset by Resume on a different account', async (t) => {
  const { boot, db, calls } = mailbox(t)
  const live = await boot('restored')
  const message = await live.send('message')
  const receipt = live.receipt(message)
  assert.equal(receipt.state, 'received')
  const [project] = db.load()
  // Both the new thread handle and its configured account are valid but
  // the last confirmed delivery belongs to the original profile.
  delete project.workers[1].accountId
  project.workers[1].codex = 'other'
  db.save(project)
  calls.length = 0
  const changed = await boot('restored')
  const [issue] = changed.p.issues
  assert.equal(issue.kind, 'interrupted')
  await assert.rejects(changed.resolve(issue.id, 'Resume'), /recipient changed/)
  assert.deepEqual(changed.receipt(message), receipt)
  assert.ok(!issue.closed)
  assert.deepEqual(calls, [])
})

test('a stale recipient in a reply batch leaves the complete Inbox decision open', async (t) => {
  const { boot, db, calls } = mailbox(t)
  const lost = await boot('lost')
  const first = await lost.send('handoff')
  const [project] = db.load()
  const next = { ...project.messages.find((m) => m.id === first), id: id(), to: 'a' }
  project.messages.push(next)
  const issue = project.issues.find((i) => i.message === first)
  issue.deliveries = [first, next.id]
  db.save(project)
  const live = await boot('offline')
  calls.length = 0
  const before = db.load()
  await assert.rejects(live.resolve(issue.id, 'Resume'), /recipient changed/)
  assert.deepEqual(db.load(), before)
  assert.deepEqual(calls, [])
})
