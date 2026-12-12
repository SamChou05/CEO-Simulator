import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { liveActivity, observeItem } from '../server/live-items.mjs'
import { makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const p = makeProject('Development', '/repo', 'main')
  p.workers.push({ id: 'reader', codex: 'thread', name: 'Reader', role: 'Inspect', chat: [] })
  store.save(p)
  const client = new EventEmitter()
  let changes = 0
  const relay = new Coordinator(store, client, () => changes++)
  const [worker] = relay.projects[0].workers
  worker.run = { turn: 'run' }
  const item = (type, id, completed = false, extra = {}, scope = {}) =>
    client.emit('event', {
      method: completed ? 'item/completed' : 'item/started',
      params: { threadId: 'thread', turnId: 'run', item: { type, id, ...extra }, ...scope },
    })
  const visible = () => relay.snapshot().projects[0].workers[0].run?.activity
  return { worker, item, visible, store, changes: () => changes }
}

test('tool notifications publish only grouped observations bound to the confirmed turn', (t) => {
  const { worker, item, visible, changes, store } = fixture(t)
  const extra = { tool: 'relay_send', arguments: { text: 'PRIVATE_MESSAGE' } }
  for (const scope of [{ turnId: undefined }, { turnId: 'old' }, { threadId: 'elsewhere' }])
    item('dynamicToolCall', 'a', false, extra, scope)
  item('dynamicToolCall', '', false, extra)
  item('dynamicToolCall', 'a', true, extra)
  item('dynamicToolCall', 'a', false, extra)
  item('reasoning', 'reason')
  assert.equal(visible(), undefined)
  assert.equal(changes(), 0)
  item('dynamicToolCall', 'b', false, extra)
  item('dynamicToolCall', 'b', false, extra)
  item('mcpToolCall', 'c', false, { server: 'PRIVATE_HOST' })
  item('webSearch', 'd', false, { query: 'PRIVATE_SEARCH' })
  item('dynamicToolCall', 'e', false, { tool: 'relay_ack' })
  assert.equal(changes(), 4)
  const groups = visible()
  assert.deepEqual(
    groups.map(({ kind, count }) => [kind, count]),
    [
      ['message', 2],
      ['search', 1],
      ['tool', 1],
    ],
  )
  for (const entry of groups) {
    assert.deepEqual(Object.keys(entry).sort(), ['count', 'kind', 'since'])
    assert.ok(Number.isSafeInteger(entry.since))
  }
  assert.doesNotMatch(JSON.stringify(groups), /PRIVATE/)
  assert.ok(!('activity' in worker.run))
  item('commandExecution', 'cmd', false, { command: 'pwd' })
  item('fileChange', 'file', false, { changes: [] })
  assert.deepEqual(
    visible()
      .slice(0, 2)
      .map((x) => x.kind),
    ['file', 'command'],
  )
  assert.deepEqual(store.load()[0].workers[0].run, { turn: 'run' })
  item('commandExecution', 'cmd', true, { exitCode: 0, command: 'pwd' })
  item('fileChange', 'file', true, { status: 'completed', changes: [] })
  item('dynamicToolCall', 'e', true, { tool: 'relay_ack' })
  assert.deepEqual(
    visible().map((x) => x.kind),
    ['search', 'tool', 'message'],
  )
  item('dynamicToolCall', 'b', true, extra)
  item('mcpToolCall', 'c', true)
  item('webSearch', 'd', true)
  assert.equal(visible(), undefined)
})

test('a previous turn or a stop in progress cannot claim an active tool', (t) => {
  const { worker, item, visible } = fixture(t)
  item('mcpToolCall', 'id')
  for (const key of ['finishing', 'stop', 'checkingStop', 'stopIssue']) {
    worker.run[key] = true
    assert.equal(visible(), undefined)
    delete worker.run[key]
  }
  worker.run.turn = 'next'
  assert.equal(visible(), undefined)
  item('mcpToolCall', 'id', false, {}, { turnId: 'next' })
  item('mcpToolCall', 'id', true)
  assert.equal(visible()[0].count, 1)
  worker.run = { turn: 'next' }
  assert.equal(visible(), undefined)
})

test('time of the oldest open item follows completion and late replays do not resurrect it', () => {
  const run = { turn: 't' }
  const first = { type: 'dynamicToolCall', tool: 'relay_team', id: 'first' }
  const second = { type: 'dynamicToolCall', tool: 'relay_lookup', id: 'second' }
  assert.ok(observeItem(run, 't', first, false, 1))
  assert.ok(observeItem(run, 't', second, false, 2))
  assert.deepEqual(liveActivity(run), [{ kind: 'lookup', since: 1, count: 2 }])
  assert.ok(observeItem(run, 't', first, true, 3))
  assert.equal(observeItem(run, 't', first, false, 4), false)
  assert.deepEqual(liveActivity(run), [{ kind: 'lookup', since: 2, count: 1 }])
})
