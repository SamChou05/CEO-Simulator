import assert from 'node:assert/strict'
import { on, once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import WebSocket from 'ws'
import { Terminals } from '../server/terminal/sessions.mjs'
import { mountTerminals } from '../server/terminal/socket.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const start = { type: 'start', cols: 90, rows: 32 }

function fixture(t) {
  const cwd = temporaryRepository(t)
  const other = temporaryRepository(t)
  const projects = [
    { id: 'one', cwd },
    { id: 'two', cwd },
    { id: 'other', cwd: other },
  ]
  const checks = new Set()
  const launches = []
  const service = new Terminals(
    () => projects,
    (cwd, action) => {
      const pty = {
        cwd,
        action,
        onData() {},
        onExit(exit) {
          this.exit = exit
        },
        write(data) {
          this.input = data
        },
        kill(signal) {
          this.signal = signal
        },
      }
      launches.push(pty)
      return pty
    },
    (path) => checks.has(path),
  )
  t.after(() => service.close())
  function connect(project) {
    const events = []
    const client = service.connect(project, '', (event) => events.push(event))
    return { ...client, events }
  }
  return { cwd, other, checks, launches, service, connect }
}

test('a running check blocks new shells only in its checkout and leaves existing input alone', async (t) => {
  const { cwd, other, checks, launches, service, connect } = fixture(t)
  const client = connect('one')
  await client.handle(start)
  const { id } = client.events.find((e) => e.type === 'attached')
  checks.add(cwd)
  await assert.rejects(client.handle(start), /\bcheck\b/i)
  await assert.rejects(connect('two').handle(start), /\bcheck\b/i)
  await client.handle({ type: 'input', id, data: 'hello' })
  assert.equal(launches[0].input, 'hello')
  assert.equal(service.busy(other), false)
  await connect('other').handle(start)
  assert.deepEqual(
    launches.map((pty) => pty.cwd),
    [cwd, other],
  )
  assert.equal(service.busy(other), true)
})

test('a check starting during action catalog validation prevents the reviewed launch', async (t) => {
  const { cwd, checks, launches, service, connect } = fixture(t)
  writeFileSync(join(cwd, 'relay.json'), JSON.stringify({ actions: { smoke: 'echo smoke' } }))
  const client = connect('one')
  await client.handle({ type: 'refresh' })
  const [action] = client.events.find((e) => e.type === 'catalog').actions
  const reviewed = { ...start, fingerprint: action.fingerprint }
  const pending = client.handle(reviewed)
  // The async catalog read yields before launch. No timer or filesystem race is needed.
  checks.add(cwd)
  await assert.rejects(pending, /\bcheck\b/i)
  const alreadyBlocked = client.handle(reviewed)
  checks.delete(cwd)
  await assert.rejects(alreadyBlocked, /\bcheck\b/i)
  assert.equal(launches.length, 0)
  assert.equal(service.busy(cwd), false)
  await client.handle(reviewed)
  assert.deepEqual(
    launches.map((pty) => pty.action),
    [action],
  )
  assert.equal(service.busy(cwd), true)
})

test('busy tracks disconnected and stopping sessions across projects until the last PTY exits', async (t) => {
  const { cwd, launches, service, connect } = fixture(t)
  const first = connect('one')
  const second = connect('two')
  await first.handle(start)
  await second.handle(start)
  first.close()
  launches[1].exit({ exitCode: 0 })
  assert.equal(service.busy(cwd), true)
  const { id } = first.events.find((e) => e.type === 'attached')
  await connect('one').handle({ type: 'stop', id })
  assert.equal(launches[0].signal, 'SIGHUP')
  assert.equal(service.busy(cwd), true)
  launches[0].exit({ exitCode: 1 })
  assert.equal(service.busy(cwd), false)
})

test(
  'the socket mount passes the checkout guard through to reviewed actions',
  { timeout: 5000 },
  async (t) => {
    const cwd = temporaryRepository(t)
    writeFileSync(join(cwd, 'relay.json'), JSON.stringify({ actions: { smoke: 'exit 0' } }))
    const host = createServer().listen(0, '127.0.0.1')
    await once(host, 'listening')
    const { port } = host.address()
    const terminals = mountTerminals(
      host,
      port,
      () => [{ id: 'one', cwd }],
      (path) => path === cwd,
    )
    const socket = new WebSocket(
      'ws://127.0.0.1:' + port + '/api/terminal?project=one',
      'relay.terminal.v1',
      {
        origin: 'http://127.0.0.1:' + port,
      },
    )
    t.after(() => {
      socket.terminate()
      terminals.close()
      host.close()
    })
    for await (const [data] of on(socket, 'message', { signal: t.signal })) {
      const message = JSON.parse(data)
      if (message.type === 'catalog') {
        socket.send(JSON.stringify({ ...start, fingerprint: message.actions[0].fingerprint }))
      } else if (message.type !== 'sessions') {
        assert.equal(message.type, 'error')
        assert.match(message.message, /\bcheck\b/i)
        assert.equal(terminals.count(), 0)
        assert.equal(terminals.busy(cwd), false)
        return
      }
    }
  },
)
