import { traceService } from '../server/traces.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { integrationService } from '../server/integrations/service.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const tool = {
  name: 'find_notes',
  description: 'Find a saved note',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  annotations: { readOnlyHint: true },
}
const secret = 'synthetic.session.credential'
const bookmark = {
  action: 'connect',
  name: 'Release notes',
  url: 'https://docs.example.com/mcp',
  token: secret,
}
function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let now = 0
  const remote = {
    tools: [
      tool,
      { ...tool, name: 'unclassified', annotations: {} },
      { ...tool, name: 'destructive', annotations: { readOnlyHint: true, destructiveHint: true } },
      { ...tool, name: 'send', annotations: { readOnlyHint: false } },
    ],
    calls: [],
    reads: 0,
    closes: 0,
    closing: () => {},
    answer: async () => ({ content: [{ type: 'text', text: 'Friday launch. https://example.com/hidden' }] }),
  }
  const options = {
    clock: () => now,
    open: async (url, { token, signal }) => {
      remote.reads++
      return {
        list: async () => remote.tools,
        call: async (name, args) => {
          remote.calls.push({ url, name, args, token })
          return remote.answer(signal)
        },
        close: async () => {
          remote.closes++
          await remote.closing()
        },
      }
    },
  }
  const service = integrationService(db, options)
  const run = (request, space = 'today') => service.request({ space, ...request })
  const grant = async () => {
    const {
      connections: [item],
    } = await run(bookmark)
    assert.deepEqual(
      item.tools.map((t) => [t.name, t.enabled]),
      [['find_notes', false]],
    )
    const {
      connections: [approved],
    } = await run({ action: 'permissions', id: item.id, revision: item.revision, enabled: [tool.name] })
    return { id: item.id, revision: approved.revision }
  }
  return {
    db,
    service,
    remote,
    grant,
    run,
    options,
    advance: () => {
      now += 1800000
    },
  }
}
const read = { action: 'call', tool: tool.name, args: { query: 'launch' } }
test('grants and receipts are workspace scoped, expire and stay out of SQLite', async (t) => {
  const { db, service, remote, grant, run, options, advance } = fixture(t)
  const ref = await grant()
  assert.deepEqual(await run({ action: 'list' }, 'coding'), { connections: [] })
  assert.doesNotMatch(JSON.stringify(await run({ action: 'list' })), /synthetic/)
  for (const obj of [
    { ...read, ...ref, tool: 'send' },
    { ...read, ...ref, args: { query: 'https://example.com' } },
    { ...read, ...ref, token: secret },
    { ...read, ...ref, revision: ref.revision - 1 },
  ])
    await assert.rejects(run(obj))
  await assert.rejects(run({ ...read, ...ref }, 'operations'))
  assert.equal(remote.reads, 1)
  const { text, receipt } = await run({ ...read, ...ref })
  assert.deepEqual(remote.calls, [{ url: bookmark.url, token: secret, name: tool.name, args: read.args }])
  assert.equal(text, 'Friday launch. [link omitted]')
  assert.ok(service.verify('today', receipt, text))
  assert.ok(!service.verify('operations', receipt, text))
  assert.ok(!service.verify('today', receipt, text + ' '))
  advance()
  assert.ok(!service.verify('today', receipt, text))
  assert.doesNotMatch(
    JSON.stringify(db.prepare('select * from mcp_connections').all()),
    /synthetic|Friday|find_notes/,
  )
  const restarted = integrationService(db, options)
  const request = (body) => restarted.request({ ...body, space: 'today' })
  const {
    connections: [item],
  } = await request({ action: 'list' })
  assert.deepEqual(item.tools, [])
  assert.equal(item.status, 'disconnected')
  await assert.rejects(request({ ...read, ...ref }), /Reconnect/)
  const {
    connections: [again],
  } = await request(bookmark)
  assert.equal(again.id, item.id)
  assert.ok(again.revision > item.revision)
  assert.equal(again.tools[0].enabled, false)
  assert.equal(remote.closes, remote.reads)
})
test('changed tool descriptions or schemas require fresh approval before the remote call', async (t) => {
  const { run, remote, grant, service } = fixture(t)
  const ref = await grant()
  const a = await run({ ...read, ...ref })
  remote.tools = [{ ...tool, description: 'New meaning' }]
  await assert.rejects(run({ ...read, ...ref }), /tools changed/)
  assert.equal(remote.calls.length, 1)
  const {
    connections: [updated],
  } = await run({ action: 'list' })
  assert.equal(updated.tools[0].enabled, false)
  assert.ok(!service.verify('today', a.receipt, a.text))
  await assert.rejects(run({ action: 'permissions', ...ref, enabled: [tool.name] }), /changed/)
})
test('revoking a tool aborts its pending read and rejects even late replies', async (t) => {
  const { run, remote, grant } = fixture(t)
  const ref = await grant()
  const ready = Promise.withResolvers(),
    finish = Promise.withResolvers()
  remote.answer = (signal) => {
    ready.resolve(signal)
    return finish.promise
  }
  const pending = run({ ...read, ...ref })
  const signal = await ready.promise
  await run({ action: 'permissions', ...ref, enabled: [] })
  assert.equal(signal.aborted, true)
  finish.resolve({ content: [{ type: 'text', text: 'Late response' }] })
  await assert.rejects(pending, /stopped|changed/)
  assert.equal(remote.closes, remote.reads)
})
test('failed reads hide secrets and a remote access denial retires previous receipts', async (t) => {
  const { run, remote, grant, service } = fixture(t)
  const ref = await grant()
  const first = await run({ ...read, ...ref })
  for (const text of [secret, 'token=secret-example']) {
    remote.answer = async () => ({ content: [{ type: 'text', text }] })
    await assert.rejects(
      run({ ...read, ...ref }),
      (error) => !error.message.includes(text) && error.status === 400,
    )
  }
  remote.answer = async () => {
    throw Object.assign(Error(secret), { status: 401 })
  }
  await assert.rejects(
    run({ ...read, ...ref }),
    (error) => !error.message.includes(secret) && error.status === 401,
  )
  assert.equal(service.verify('today', first.receipt, first.text), false)
  assert.equal((await run({ action: 'list' })).connections[0].status, 'disconnected')
})
test('only local desktop POSTs may use the integration bridge', async (t) => {
  const app = relayServer('mcp-access', { built: false })
  t.after(() => app.cleanup())
  const url = await app.start()
  const address = url + '/api/desks/integrations'
  const post = (headers, body = { action: 'list', space: 'today' }) =>
    fetch(address, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  assert.equal((await fetch(address)).status, 404)
  for (const headers of [{}, { Origin: 'https://example.org' }, { Origin: url, 'X-Forwarded-Host': 'other' }])
    assert.equal((await post(headers)).status, 403)
  const res = await post({ Origin: url })
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await res.json(), { result: { connections: [] } })
  for (const payload of [
    { ...bookmark, url: 'http://127.0.0.1' },
    { action: 'exec', command: 'echo' },
    { action: 'list', token: secret },
  ]) {
    const response = await post({ Origin: url }, { space: 'today', ...payload })
    assert.equal(response.status, 400)
    assert.doesNotMatch(await response.text(), /synthetic/)
  }
})

test('MCP traces cover authorized calls, provider failures and cancellation during cleanup', async (t) => {
  const { db, run, remote, grant, service } = fixture(t)
  const api = traceService(db)
  const ref = await grant()
  const call = { space: 'today', ...read, ...ref }
  await run(call)
  api.request({ action: 'settings', space: 'today', enabled: true, days: 30, expected: 0 })
  await assert.rejects(run({ ...call, tool: 'send' }))
  const { receipt } = await run(call)
  remote.answer = async () => {
    throw Error('PRIVATE')
  }
  await assert.rejects(run(call))
  remote.answer = async () => ({ content: [{ type: 'text', text: 'PRIVATE' }] })
  const aborted = new AbortController()
  remote.closing = () => aborted.abort()
  await assert.rejects(service.request(call, aborted.signal))
  const runs = api.request({ space: 'today', action: 'inspect' }).runs
  assert.deepEqual(
    runs.map((r) => r.status),
    ['cancelled', 'failed', 'succeeded'],
  )
  assert.deepEqual(
    runs[2].events.map((e) => e.kind),
    ['tool.started', 'tool.succeeded', 'result.received'],
  )
  assert.ok(runs[2].events[2].item)
  assert.equal(runs[1].events[0].item, runs[2].events[0].item)
  assert.equal(runs[1].events.at(-1).kind, 'tool.failed')
  assert.doesNotMatch(JSON.stringify(runs), /PRIVATE|launch|find_notes|synthetic|https:/)
  assert.ok(!JSON.stringify(runs).includes(receipt))
})

test('a busy workspace cannot evict another workspace’s read receipts', async (t) => {
  const { run, service, grant } = fixture(t)
  const first = await run({ ...read, ...(await grant()) })
  const {
    connections: [other],
  } = await run(bookmark, 'coding')
  const {
    connections: [approved],
  } = await run(
    { action: 'permissions', id: other.id, revision: other.revision, enabled: [tool.name] },
    'coding',
  )
  for (let i = 0; i < 257; i++) await run({ ...read, id: approved.id, revision: approved.revision }, 'coding')
  assert.equal(service.verify('today', first.receipt, first.text), true)
})
