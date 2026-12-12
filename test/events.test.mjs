import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { createServer, get } from 'node:http'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createEventStream, snapshotCursor } from '../server/events.mjs'
import { SnapshotOrder } from '../src/snapshotOrder.mjs'

class Response extends EventEmitter {
  frames = []
  writableNeedDrain = false
  writeHead(status, headers) {
    assert.equal(status, 200)
    assert.equal(headers['Content-Type'], 'text/event-stream')
    assert.equal(headers['X-Accel-Buffering'], 'no')
  }
  write(frame) {
    assert.equal(this.writableNeedDrain, false, 'write during backpressure')
    this.frames.push(frame)
    this.writableNeedDrain = this.slow
    return !this.slow
  }
  drain() {
    this.writableNeedDrain = false
    this.emit('drain')
  }
  end() {
    this.ended = true
    this.emit('close')
  }
}

function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  let revision = 0
  const snapshot = t.mock.fn(() => ({ revision }))
  const stream = createEventStream(snapshot)
  t.after(stream.close)
  const connect = (slow = false) => {
    const res = new Response()
    res.slow = slow
    stream.subscribe(res)
    return res
  }
  const change = () => {
    revision++
    stream.publish()
  }
  return { stream, snapshot, connect, change, tick: (ms = 70) => t.mock.timers.tick(ms) }
}
const frame = (revision) => 'data: ' + JSON.stringify({ revision }) + '\n\n'

test('a drain without a skipped update never requests another snapshot', (t) => {
  const { connect, tick, snapshot } = fixture(t)
  const slow = connect(true)
  assert.deepEqual(slow.frames, [frame(0)])
  slow.drain()
  tick(2000)
  assert.equal(snapshot.mock.callCount(), 1)
  assert.deepEqual(slow.frames, [frame(0)])
})

test('blocked clients receive only the latest missed state without replaying to other clients', (t) => {
  const { connect, tick, change, snapshot } = fixture(t)
  const slow = connect(true)
  const quick = connect()
  change()
  change()
  tick()
  change()
  tick()
  assert.deepEqual(quick.frames, [frame(0), frame(2), frame(3)])
  assert.deepEqual(slow.frames, [frame(0)])
  slow.drain()
  assert.deepEqual(slow.frames, [frame(0), frame(3)])
  slow.drain()
  tick()
  assert.deepEqual(quick.frames, [frame(0), frame(2), frame(3)])
  assert.deepEqual(slow.frames, [frame(0), frame(3)])
  assert.equal(snapshot.mock.callCount(), 5)
})

test('an in-flight batch sends one shared frame and a new subscriber receives its initial state once', (t) => {
  const { connect, tick, change, snapshot } = fixture(t)
  const slow = connect(true)
  change()
  tick()
  assert.equal(snapshot.mock.callCount(), 1)
  const quick = connect()
  change()
  slow.drain()
  const late = connect()
  tick()
  assert.deepEqual(slow.frames, [frame(0), frame(2)])
  assert.deepEqual(quick.frames, [frame(1), frame(2)])
  assert.deepEqual(late.frames, [frame(2)])
  assert.equal(snapshot.mock.callCount(), 4)
})

test('heartbeats skip blocked responses and disconnect or shutdown cleans up only the affected streams', (t) => {
  const { connect, tick, stream, change, snapshot } = fixture(t)
  const slow = connect(true)
  const quick = connect()
  tick(15000)
  assert.deepEqual(slow.frames, [frame(0)])
  assert.deepEqual(quick.frames, [frame(0), ': heartbeat\n\n'])
  change()
  slow.emit('close')
  assert.equal(slow.listenerCount('drain'), 0)
  slow.drain()
  tick()
  assert.deepEqual(slow.frames, [frame(0)])
  assert.equal(quick.frames.at(-1), frame(1))
  const other = connect(true)
  change()
  stream.close()
  assert.ok(quick.ended && other.ended)
  assert.equal(quick.listenerCount('drain'), 0)
  assert.equal(other.listenerCount('close'), 0)
  const calls = snapshot.mock.callCount()
  tick(30000)
  assert.equal(snapshot.mock.callCount(), calls)
  assert.equal(quick.frames.at(-1), frame(1))
})

test('an oversized frame on a real idle HTTP connection drains once', { timeout: 5000 }, async (t) => {
  const snapshot = t.mock.fn(() => ({ value: 'x'.repeat(1024 * 1024) }))
  const stream = createEventStream(snapshot)
  const server = createServer((_, response) => stream.subscribe(response))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const req = get({ hostname: '127.0.0.1', port: server.address().port, path: '/api/events' })
  t.after(() => {
    req.destroy()
    stream.close()
    server.close()
  })
  const [response] = await once(req, 'response')
  assert.equal(response.headers['content-type'], 'text/event-stream')
  let data = ''
  response.setEncoding('utf8')
  response.on('data', (chunk) => (data += chunk))
  while (!data.includes('\n\n')) await once(response, 'data')
  // More than two publish intervals, with no changes to the workspace.
  await delay(180)
  assert.equal(snapshot.mock.callCount(), 1)
  assert.equal(data.split('data: ').length, 2)
})

test('a slow stream and HTTP refresh share read order even across a restart', (t) => {
  const cursor = snapshotCursor()
  const stream = createEventStream(() => ({ projects: [] }), cursor)
  const res = new Response()
  t.after(stream.close)
  const order = new SnapshotOrder()
  stream.subscribe(res)
  const match = /^id: (\S+)\ndata: \{"projects":\[\]\}\n\n$/.exec(res.frames[0])
  assert.ok(match)
  const first = match[1]
  const second = cursor()
  const third = cursor()
  const request = order.serial
  assert.equal(order.accept(first), true)
  assert.equal(order.accept(third, request), true)
  assert.equal(order.accept(second), false)
  assert.equal(order.accept(third), false)
  const stale = order.serial
  assert.equal(order.accept(cursor()), true)
  const restart = snapshotCursor()
  assert.equal(order.accept(restart(), stale), false)
  assert.equal(order.accept(restart()), true)
  assert.equal(order.accept(cursor()), false)
  assert.equal(order.accept(restart()), true)
  assert.equal(order.serial, 5)
})

test('only a fresh unversioned refresh may overwrite a live frame', () => {
  const order = new SnapshotOrder()
  const before = order.serial
  assert.equal(order.accept(''), true)
  assert.equal(order.accept(null, before), false)
  assert.equal(order.accept(null, order.serial), true)
  for (const value of ['boot:0', 'bad', 'boot:1.5', 'boot:9007199254740993']) {
    assert.equal(order.accept(value), false)
  }
  assert.equal(order.serial, 2)
})
