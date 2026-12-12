import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, realpathSync, writeFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import WebSocket from 'ws'
import { mountTerminals, terminalOrigin } from '../server/terminal/socket.mjs'
import { Terminals } from '../server/terminal/sessions.mjs'
import { actionCatalog } from '../server/terminal/actions.mjs'

function repo(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-terminal-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q', dir])
  return dir
}
const start = { type: 'start', cols: 90, rows: 32 }

test('terminal upgrade only accepts loopback, exact origin and protocol', () => {
  const host = '127.0.0.1:4321'
  const headers = { origin: 'http://' + host, host, 'sec-websocket-protocol': 'relay.terminal.v1' }
  assert.equal(terminalOrigin({ headers }, 4321), true)
  for (const change of [
    { origin: 'null' },
    { origin: undefined },
    { origin: 'http://localhost:4321' },
    { origin: 'http://127.0.0.1:3000' },
    { host: 'remote', origin: 'http://remote' },
    { 'sec-websocket-protocol': 'vite-hmr' },
  ]) {
    assert.equal(terminalOrigin({ headers: { ...headers, ...change } }, 4321), false)
  }
})
test('project actions show hooks, skip symlinks and reject a changed command', async (t) => {
  const cwd = repo(t)
  const path = join(cwd, 'package.json')
  writeFileSync(
    path,
    JSON.stringify({ scripts: { test: 'echo tests', pretest: 'echo setup', '-bad': 'echo bad' } }),
  )
  symlinkSync(path, join(cwd, 'relay.json'))
  const { actions, warnings } = await actionCatalog(cwd)
  assert.equal(warnings.length, 1)
  assert.equal(actions.length, 2)
  assert.equal(actions[0].launch, 'npm run test')
  assert.deepEqual(
    actions[0].steps.map((x) => x.command),
    ['echo setup', 'echo tests'],
  )
  writeFileSync(path, JSON.stringify({ scripts: { test: 'echo changed' } }))
  const service = new Terminals(
    () => [{ id: 'a', cwd }],
    () => assert.fail('ran without review'),
  )
  const client = service.connect('a', '', () => {})
  await assert.rejects(client.handle({ ...start, fingerprint: actions[0].fingerprint }), /changed/)
  service.close()
})
test('terminal selection respects repository scope, attachment, input and exit', async (t) => {
  const checkout = repo(t),
    other = repo(t)
  const projects = [
    { id: 'a', cwd: checkout, workers: [] },
    { id: 'b', cwd: other },
    { id: 'd', demo: true },
  ]
  let sent = '',
    data,
    exit
  const service = new Terminals(
    () => projects,
    (cwd) => {
      assert.equal(cwd, checkout)
      return {
        onData(fn) {
          data = fn
        },
        onExit(fn) {
          exit = fn
        },
        write(s) {
          sent = s
        },
        kill() {
          exit({ exitCode: 1 })
        },
      }
    },
  )
  assert.throws(() => service.connect('d', '', () => {}), /local repository/)
  assert.throws(() => service.connect('a', 'unknown', () => {}), /active agent/)
  const events = []
  const client = service.connect('a', '', (msg) => events.push(msg))
  await client.handle(start)
  const id = events[0].id
  assert.ok(id)
  await assert.rejects(service.connect('b', '', () => {}).handle({ type: 'attach', id }), /not found/)
  await assert.rejects(client.handle({ type: 'input', id: 'wrong', data: 'who' }), /No live/)
  await assert.rejects(client.handle({ type: 'resize', id, cols: 0, rows: 9000 }), /Invalid/)
  await client.handle({ type: 'input', id, data: 'hello' })
  assert.equal(sent, 'hello')
  client.close()
  data('a'.repeat(300000) + 'tail')
  const again = service.connect('a', '', (msg) => events.push(msg))
  await again.handle({ type: 'attach', id })
  assert.equal(events.at(-1).buffer.length, 256 * 1024)
  assert.ok(events.at(-1).buffer.endsWith('tail'))
  await assert.rejects(again.handle({ type: 'remove', id }), /Stop/)
  await again.handle({ type: 'stop', id })
  await again.handle({ type: 'remove', id })
  assert.equal(service.sessions.size, 0)
  service.close()
})
test(
  'real local PTY runs a reviewed action once and replays the transcript on reconnect',
  { timeout: 12000 },
  async (t) => {
    const cwd = repo(t)
    const previous = process.env.SHELL
    process.env.SHELL = '/bin/sh'
    writeFileSync(
      join(cwd, 'relay.json'),
      JSON.stringify({ actions: { smoke: 'echo "verified:$PWD"; exit 7' } }),
    )
    const host = createServer()
    host.listen(0, '127.0.0.1')
    await once(host, 'listening')
    const port = host.address().port
    const server = mountTerminals(host, port, () => [{ id: 'a', cwd }])
    t.after(() => {
      if (previous) process.env.SHELL = previous
      else delete process.env.SHELL
      server.close()
      host.close()
    })
    const connect = () => {
      const ws = new WebSocket('ws://127.0.0.1:' + port + '/api/terminal?project=a', 'relay.terminal.v1', {
        origin: 'http://127.0.0.1:' + port,
      })
      const queue = []
      ws.on('message', (s) => queue.push(JSON.parse(s.toString())))
      const next = async (predicate) => {
        for (;;) {
          if (!queue.length) await once(ws, 'message')
          const packet = queue.shift()
          assert.notEqual(packet.type, 'error', packet.message)
          if (predicate(packet)) return packet
        }
      }
      return { ws, next }
    }
    const a = connect()
    const { actions } = await a.next((m) => m.type === 'catalog')
    a.ws.send(JSON.stringify({ ...start, fingerprint: actions[0].fingerprint }))
    const { id } = await a.next((m) => m.type === 'attached')
    const exited = await a.next((m) => m.type === 'sessions' && m.items[0]?.exit)
    assert.equal(exited.items[0].exit.exitCode, 7)
    a.ws.close()
    const b = connect()
    await b.next((m) => m.type === 'catalog')
    b.ws.send(JSON.stringify({ type: 'attach', id }))
    const replay = await b.next((m) => m.type === 'attached')
    assert.ok(replay.buffer.includes('verified:' + cwd))
    assert.equal(replay.readOnly, true)
    assert.equal(server.count(), 0)
    b.ws.close()
  },
)
