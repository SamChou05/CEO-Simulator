import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { splitImportedResult } from '../server/imported-result.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const send = (to = 'B') =>
  JSON.stringify({
    tool: 'relay_send',
    arguments: { kind: 'message', to, defer: true, text: 'UNIQUE_SECRET' },
  })

async function fixture(t, { review = false, imported = true } = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Reports', '/fixture', 'main')
  project.workers = ['C', 'B', 'A'].map((name) => ({
    name,
    id: name,
    codex: name,
    chat: [],
    imported: imported && name === 'C',
  }))
  db.save(project)
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, args) {
      if (method !== 'turn/start') return {}
      starts.push(args)
      return { turn: { id: id() } }
    },
  })
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  const [p] = c.projects
  client.emit('ready')
  const act = async (type, fields) => {
    const key = await c.action({ type, key: id(), project: p.id, ...fields })
    await flush()
    return key
  }
  const key = await act('task', { title: 'Prepare API', worker: 'C', review })
  const source = p.tasks.find((task) => task.id === key)
  const worker = p.workers[0]
  const { turn: turnId, key: attempt } = worker.run
  const finish = async (text) => {
    const item = { type: 'agentMessage', id: id(), phase: 'final_answer', text }
    client.emit('event', { method: 'item/completed', params: { threadId: 'C', turnId, item } })
    const packet = {
      method: 'turn/completed',
      params: { threadId: 'C', turn: { id: turnId, status: 'completed', items: [item] } },
    }
    client.emit('event', packet)
    await flush()
    client.emit('event', packet)
    await flush()
    assert.equal(db.load()[0].workers[0].chat.find((row) => row.id === item.id).text, text)
  }
  return { act, p, source, starts, finish, prefix: 'RELAY_' + attempt + ' ' }
}

test('an imported command goes only to its destination, never the downstream prerequisite', async (t) => {
  const { act, p, source, starts, finish, prefix } = await fixture(t)
  await act('task', { worker: 'A', title: 'Document API', deps: [source.id] })
  const prose = 'Done ✓\r\nTests passed.'
  await finish(prose + '\r\n' + prefix + send() + '  \r\n')
  assert.equal(source.status, 'completed')
  assert.equal(source.result, prose)
  assert.deepEqual(
    starts.map((s) => s.threadId),
    ['C', 'A'],
  )
  assert.doesNotMatch(JSON.stringify(starts[1]), /UNIQUE_SECRET|RELAY_/)
  const reports = JSON.parse(groupText(starts[1].additionalContext, 'relayResults'))
  assert.deepEqual(
    reports.map((r) => r.text),
    [prose],
  )
  assert.deepEqual(
    p.messages.map((m) => [m.to, m.text, m.defer]),
    [['B', 'UNIQUE_SECRET', true]],
  )
})

test('an imported command alone leaves only the completion fallback in review', async (t) => {
  const { p, source, finish, prefix } = await fixture(t, { review: true })
  await finish(prefix + send())
  assert.equal(source.status, 'blocked')
  assert.equal(source.result, 'Turn completed.')
  assert.equal(p.issues[0].result, source.result)
  assert.equal(p.messages.length, 1)
})

for (const [kind, payload] of [
  ['malformed', '{bad JSON'],
  ['rejected', send('missing')],
])
  test('a ' + kind + ' command fails without publishing a result', async (t) => {
    const { p, source, finish, prefix } = await fixture(t)
    await finish('Done\n' + prefix + payload)
    assert.equal(source.status, 'failed')
    assert.equal(source.result, undefined)
    assert.equal(p.messages.length, 0)
  })

test('a completion that overtakes a stop keeps prose without executing or publishing the command', async (t) => {
  const { p, source, finish, prefix, act } = await fixture(t)
  await act('interrupt', { worker: 'C', expectedTurnId: p.workers[0].run.turn })
  await finish('Done\n' + prefix + send())
  assert.equal(source.status, 'completed')
  assert.equal(source.result, 'Done')
  assert.equal(p.messages.length, 0)
})

test('native worker output stays verbatim even with a protocol-like last line', async (t) => {
  const { p, source, finish, prefix } = await fixture(t, { imported: false })
  const text = 'Example:\n' + prefix + send()
  await finish(text)
  assert.equal(source.result, text)
  assert.equal(p.messages.length, 0)
})

test('only the last protocol line can execute and no repeated command reaches review', async (t) => {
  const { p, source, finish, prefix } = await fixture(t, { review: true })
  await finish('Summary\n' + prefix + send('A') + '\n' + prefix + send('B'))
  assert.equal(source.result, 'Summary')
  assert.equal(p.issues[0].result, 'Summary')
  assert.deepEqual(
    p.messages.map((m) => m.to),
    ['B'],
  )
})

test('historical splitting requires the original attempt and preserves unrelated prose verbatim', () => {
  const text = '  Result ✓\nRELAY_other ' + send() + '  \n'
  assert.deepEqual(splitImportedResult(text, 'current'), { result: text })
  assert.deepEqual(splitImportedResult(text, undefined), { result: text })
  assert.deepEqual(splitImportedResult(text, 'other'), { result: '  Result ✓', command: send() })
  const example = 'RELAY_other ' + send() + '\nEnd of example.  \n'
  assert.deepEqual(splitImportedResult(example, 'other'), { result: example })
})
