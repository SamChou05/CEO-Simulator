import assert from 'node:assert/strict'
import dns from 'node:dns'
import { once } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { openMcp, validateEndpoint } from '../server/integrations/transport.mjs'

const endpoint = 'https://mcp.example.com/api/mcp'
const init = {
  protocolVersion: '2025-06-18',
  serverInfo: { name: 'fixture', version: '1' },
  capabilities: { tools: {} },
}
const publicIP = { address: '1.1.1.1', family: 4 }
const localIP = { address: '127.0.0.1', family: 4 }

function result(res, id, value) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ jsonrpc: '2.0', id, result: value }))
}

// Only the test runner substitutes the network. Exercise Node's HTTP framing
// and the real address filter, then route the checked IP to a loopback fixture.
async function fixture(t, handlers = {}, resolve = () => [publicIP]) {
  const requests = []
  const pins = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const packet = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}
    const method = packet.method ?? req.method
    requests.push({ method, packet, headers: req.headers, path: req.url })
    if (handlers[method]) return handlers[method](res, packet)
    if (method === 'initialize') {
      res.setHeader('Mcp-Session-Id', 'session-A')
      return result(res, packet.id, init)
    }
    res.writeHead(method === 'DELETE' ? 405 : 202).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  t.mock.method(dns, 'lookup', (host, options, done) => {
    assert.equal(host, 'mcp.example.com')
    assert.equal(options.all, true)
    queueMicrotask(() => done(null, resolve()))
  })
  t.mock.method(https, 'request', (url, options, receive) => {
    assert.equal(url, endpoint)
    assert.equal(options.agent, false)
    assert.equal(options.rejectUnauthorized, true)
    return http.request(
      {
        ...options,
        hostname: new URL(url).hostname,
        path: new URL(url).pathname,
        port: server.address().port,
        lookup(host, opts, done) {
          options.lookup(host, opts, (error, address, family) => {
            if (error) return done(error)
            pins.push(opts.all ? address : [{ address, family }])
            if (opts.all) return done(null, [localIP])
            done(null, localIP.address, localIP.family)
          })
        },
      },
      receive,
    )
  })
  return { requests, pins }
}

test('normalizes public HTTPS and blocks credentials, URL ambiguities and non-public IP ranges', () => {
  assert.equal(validateEndpoint(' HTTPS://MCP.Example.com.:443/api/./mcp '), endpoint)
  assert.equal(validateEndpoint('https://1.1.1.1'), 'https://1.1.1.1/')
  assert.equal(validateEndpoint('https://[2606:4700:4700::1111]/'), 'https://[2606:4700:4700::1111]/')
  for (const url of [
    undefined,
    'http://mcp.example.com',
    'https:example.com',
    'https://@example.com',
    'https://x:y@example.com',
    'https://example.com:444/path',
    endpoint + '?',
    endpoint + '#',
    endpoint + '?token=hidden',
    endpoint + '#hidden',
    'https://example.com\\@localhost',
    ...[
      'localhost',
      'mcp.localhost.',
      'mcp.internal',
      'home.arpa',
      'example.local',
      'intranet',
      '0',
      '127.1',
      '127.0.0.1.',
      '2130706433',
      '0x7f000001',
      '0177.0.0.1',
      '10.1.1.1',
      '172.31.2.1',
      '100.100.100.200',
      '169.254.169.254',
      '192.168.0.2',
      '192.0.2.10',
      '198.19.1.1',
      '203.0.113.1',
      '224.0.0.1',
      '255.255.255.255',
      '[::]',
      '[::1]',
      '[::ffff:127.0.0.1]',
      '[fc00::1]',
      '[fe80::1]',
      '[64:ff9b::a00:1]',
      '[2001:db8::1]',
      '[2002:7f00:1::1]',
      '[3fff::1]',
      '[ff02::1]',
    ].map((host) => 'https://' + host),
  ])
    assert.throws(() => validateEndpoint(url), /public HTTPS/, String(url))
})

test('negotiates, paginates, returns raw results and deletes the session once', async (t) => {
  const tools = ['first', 'second'].map((name) => ({ name, inputSchema: { type: 'object' } }))
  const content = { content: [{ type: 'text', text: 'result' }], structuredContent: { x: 2 }, isError: true }
  const { requests, pins } = await fixture(t, {
    'tools/list': (res, { id, params }) =>
      result(res, id, params.cursor ? { tools: [tools[1]] } : { tools: [tools[0]], nextCursor: 'opaque+/' }),
    'tools/call': (res, { id }) => result(res, id, content),
  })
  const client = await openMcp(endpoint, { token: 'fixture-token' })
  assert.deepEqual(await client.list(), tools)
  assert.deepEqual(await client.call('first', { key: 'é' }), content)
  await Promise.all([client.close(), client.close()])
  await assert.rejects(client.list(), { name: 'AbortError' })
  assert.deepEqual(
    requests.map((r) => r.method),
    ['initialize', 'notifications/initialized', 'tools/list', 'tools/list', 'tools/call', 'DELETE'],
  )
  assert.deepEqual(
    requests.map((r) => r.packet.id),
    [1, undefined, 2, 3, 4, undefined],
  )
  assert.deepEqual(requests[0].packet.params.capabilities, {})
  assert.ok(requests[0].packet.params.clientInfo.name)
  assert.equal(requests[0].packet.params.protocolVersion, '2025-11-25')
  assert.deepEqual(requests[2].packet.params, {})
  assert.deepEqual(requests[3].packet.params, { cursor: 'opaque+/' })
  assert.deepEqual(requests[4].packet.params, { name: 'first', arguments: { key: 'é' } })
  for (const [index, { headers, path, packet, method }] of requests.entries()) {
    assert.equal(path, '/api/mcp')
    assert.equal(headers.authorization, 'Bearer fixture-token')
    assert.equal(headers['mcp-session-id'], index ? 'session-A' : undefined)
    assert.equal(headers['mcp-protocol-version'], index ? init.protocolVersion : undefined)
    if (method !== 'DELETE') {
      assert.equal(packet.jsonrpc, '2.0')
      assert.equal(headers.accept, 'application/json, text/event-stream')
      assert.equal(headers['content-type'], 'application/json')
    }
    assert.deepEqual(pins[index], [publicIP])
  }
})

test(
  'reads split SSE events, skips priming and notifications, answers ping and stops before EOF',
  { timeout: 3000 },
  async (t) => {
    const { requests } = await fixture(t, {
      initialize: (res, { id }) => result(res, id, init),
      'tools/call': async (res, { id }) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        res.write(
          ':comment\nid: prime\ndata:\n\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n',
        )
        res.write('data: {"jsonrpc":"2.0","id":3,"method":"ping"}\n\nevent: message\r\n')
        res.write(`data: {"jsonrpc":"2.0","id":${id},\r`)
        await setImmediate()
        const tail = Buffer.from('\ndata:"result":{"content":[{"type":"text","text":"🌍"}]}}\r\n\r\n')
        const cut = tail.indexOf('🌍') + 1
        res.write(tail.subarray(0, cut))
        await setImmediate()
        res.write(tail.subarray(cut))
      },
    })
    const client = await openMcp(endpoint)
    assert.deepEqual(await client.call('read'), { content: [{ type: 'text', text: '🌍' }] })
    await client.close()
    assert.deepEqual(requests.at(-1).packet, { jsonrpc: '2.0', id: 3, result: {} })
    assert.ok(requests.every((r) => !r.headers.authorization && !r.headers['mcp-session-id']))
  },
)

test('rejects DNS changes and mixed public/private answers before transmitting', async (t) => {
  let count = 0
  const { requests, pins } = await fixture(t, {}, () => (++count === 1 ? [publicIP] : [publicIP, localIP]))
  await assert.rejects(openMcp(endpoint), /public addresses/)
  assert.deepEqual(pins, [[publicIP]])
  assert.deepEqual(
    requests.map((r) => r.method),
    ['initialize'],
  )
})

test('does not follow redirects or relay server errors, authorization challenges or malformed bodies', async (t) => {
  const { requests } = await fixture(t, {
    initialize: (res, { id }) => {
      if (attempt === 1) return res.writeHead(401, { 'WWW-Authenticate': 'Bearer secret' }).end('secret')
      if (attempt === 2) return res.writeHead(307, { Location: 'https://example.com/secret' }).end()
      if (attempt === 3) return result(res, id + 1, init)
      if (attempt === 4) return result(res, id, { protocolVersion: 'secret' })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(attempt === 5 ? JSON.stringify({ jsonrpc: '2.0', id, error: { message: 'secret' } }) : 'secret')
    },
  })
  let attempt = 0
  for (const status of [401, 307, undefined, undefined, undefined, undefined]) {
    attempt++
    await assert.rejects(openMcp(endpoint), (error) => {
      assert.equal(error.status, status)
      assert.doesNotMatch(error.stack, /secret/)
      return true
    })
  }
  assert.equal(requests.length, 6)
})

test('bounds pagination, content sizes and expired sessions without replaying a call', async (t) => {
  const { requests } = await fixture(t, {
    'tools/list': (res, { id }) => result(res, id, { tools: [], nextCursor: 'again' }),
    'tools/call': (res, { id, params }) => {
      if (params.name === 'large') return result(res, id, { text: 'x'.repeat(2 ** 21) })
      res.writeHead(404).end()
    },
  })
  const client = await openMcp(endpoint)
  await assert.rejects(client.list(), /Invalid MCP/)
  await assert.rejects(client.call('large'), /size limit/)
  await assert.rejects(client.call('write'), /expired/)
  await assert.rejects(client.call('write'), { name: 'AbortError' })
  await client.close()
  assert.deepEqual(
    requests.slice(2).map((r) => r.method),
    ['tools/list', 'tools/list', 'tools/call', 'tools/call'],
  )
})

test(
  'aborts an open stream, cancels the matching request and permits bounded teardown',
  { timeout: 3000 },
  async (t) => {
    const controller = new AbortController()
    const { requests } = await fixture(t, {
      'tools/call': (res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write(':waiting\n\n')
        setImmediate().then(() => controller.abort(new Error('secret')))
      },
    })
    const client = await openMcp(endpoint, { signal: controller.signal })
    await assert.rejects(client.call('long'), { name: 'AbortError', message: 'MCP request cancelled.' })
    await client.close()
    assert.deepEqual(requests[3].packet, {
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: requests[2].packet.id },
    })
    assert.equal(requests[4].method, 'DELETE')
    await assert.rejects(openMcp(endpoint, { signal: controller.signal }), { name: 'AbortError' })
    assert.equal(requests.length, 5)
  },
)

test('failed initialization preserves the HTTP error and cleans up the negotiated session', async (t) => {
  const { requests } = await fixture(t, {
    'notifications/initialized': (res) => res.writeHead(401).end('secret'),
  })
  await assert.rejects(openMcp(endpoint), { status: 401, message: 'MCP authorization required.' })
  assert.deepEqual(
    requests.map((r) => r.method),
    ['initialize', 'notifications/initialized', 'DELETE'],
  )
  assert.equal(requests[2].headers['mcp-session-id'], 'session-A')
})

test(
  'a list deadline stops a stalled stream even if the server sends heartbeats',
  { timeout: 3000 },
  async (t) => {
    const deadline = new AbortController()
    const { requests } = await fixture(t, {
      'tools/list': async (res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.write(': waiting\n\n')
        await setImmediate()
        res.write(': waiting\n\n')
        await setImmediate()
        deadline.abort(new DOMException('Deadline reached', 'TimeoutError'))
      },
    })
    const client = await openMcp(endpoint)
    const timeout = AbortSignal.timeout
    t.mock.method(AbortSignal, 'timeout', (ms) => (ms === 30_000 ? deadline.signal : timeout(ms)))
    await assert.rejects(client.list(), /timed out/)
    await client.close()
    assert.deepEqual(
      requests.slice(2).map((r) => r.method),
      ['tools/list', 'notifications/cancelled', 'DELETE'],
    )
  },
)
