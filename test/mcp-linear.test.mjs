import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { getEventListeners, once } from 'node:events'
import { request } from 'node:http'
import { connect } from 'node:net'
import test from 'node:test'
import { beginLinear } from '../server/integrations/linear.mjs'

const issuer = 'https://mcp.linear.app'
const resource = issuer + '/mcp/readonly'
const protectedResource = issuer + '/.well-known/oauth-protected-resource/mcp/readonly'
const authorizationServer = issuer + '/.well-known/oauth-authorization-server'
const register = issuer + '/register'
const token = issuer + '/token'
const bearer = { token_type: 'Bearer', access_token: 'sample-token', scope: 'read' }

// No provider requests leave the process. Only the browser callback uses a socket.
function linear(overrides = {}) {
  const calls = []
  const responses = {
    [protectedResource]: { resource, authorization_servers: [issuer], scopes_supported: ['read'] },
    [authorizationServer]: {
      issuer,
      authorization_endpoint: issuer + '/authorize',
      registration_endpoint: register,
      token_endpoint: token,
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
    },
    [register]: { client_id: 'relay-test', token_endpoint_auth_method: 'none' },
    [token]: bearer,
    ...overrides,
  }
  return {
    calls,
    responses,
    async fetch(url, options) {
      calls.push({ url, ...options })
      const body = responses[url]
      if (typeof body === 'function') return body(options)
      return Response.json(body)
    },
  }
}

async function begin(t, provider, signal) {
  const flow = await beginLinear({ fetch: provider.fetch, signal })
  t.after(flow.cancel)
  const url = new URL(flow.url)
  const params = url.searchParams
  const redirect = new URL(params.get('redirect_uri'))
  assert.equal(redirect.protocol, 'http:')
  assert.equal(redirect.hostname, '127.0.0.1')
  assert.ok(Number(redirect.port) > 0)
  const callback = new URL(redirect)
  callback.search = new URLSearchParams({ state: params.get('state'), code: 'sample-code', iss: issuer })
  return { ...flow, url, params, redirect, callback }
}

async function visit(url, options) {
  assert.equal(url.hostname, '127.0.0.1')
  const req = request(url, { agent: false, ...options })
  req.end()
  const [response] = await once(req, 'response')
  let body = ''
  for await (const chunk of response) body += chunk
  return { status: response.statusCode, headers: response.headers, body }
}

async function closed(url) {
  await assert.rejects(visit(url), { code: 'ECONNREFUSED' })
}

test('Linear registers a public client and exchanges the code with read-only scope, resource and PKCE', async (t) => {
  const provider = linear()
  const { url, params, redirect, callback, result } = await begin(t, provider)
  assert.equal(url.origin + url.pathname, issuer + '/authorize')
  assert.equal(params.get('client_id'), 'relay-test')
  assert.equal(params.get('response_type'), 'code')
  assert.equal(params.get('resource'), resource)
  assert.equal(params.get('scope'), 'read')
  assert.match(params.get('state'), /^[\w-]{43}$/)
  assert.equal(params.get('code_challenge_method'), 'S256')
  const registration = provider.calls[2]
  assert.equal(registration.method, 'POST')
  assert.equal(registration.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(registration.body), {
    client_name: 'Relay',
    redirect_uris: [redirect.href],
    grant_types: ['authorization_code'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: 'read',
  })
  const response = await visit(callback)
  assert.equal(response.status, 200)
  assert.equal(response.headers['cache-control'], 'no-store')
  assert.equal(response.headers['referrer-policy'], 'no-referrer')
  assert.equal(await result, bearer.access_token)
  assert.deepEqual(
    provider.calls.map((c) => c.url),
    [protectedResource, authorizationServer, register, token],
  )
  for (const call of provider.calls) assert.equal(call.redirect, 'error')
  const exchange = provider.calls[3]
  assert.equal(exchange.method, 'POST')
  const form = new URLSearchParams(exchange.body)
  const verifier = form.get('code_verifier')
  assert.match(verifier, /^[\w-]{43}$/)
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), params.get('code_challenge'))
  assert.deepEqual(Object.fromEntries(form), {
    grant_type: 'authorization_code',
    client_id: 'relay-test',
    redirect_uri: redirect.href,
    resource,
    code: 'sample-code',
    code_verifier: verifier,
  })
  for (const secret of [verifier, 'sample-code', bearer.access_token]) {
    assert.ok(!url.href.includes(secret))
    assert.ok(!response.body.includes(secret))
  }
  assert.ok(!response.body.includes(params.get('state')))
  await closed(callback)
})

test('unrelated loopback requests and state from a concurrent login cannot consume the callback', async (t) => {
  const provider = linear()
  const first = await begin(t, provider)
  const second = await begin(t, provider)
  const { callback, result } = first
  assert.notEqual(first.params.get('code_challenge'), second.params.get('code_challenge'))
  assert.equal((await visit(callback, { method: 'POST' })).status, 404)
  assert.equal((await visit(callback, { headers: { host: 'untrusted.example' } })).status, 404)
  assert.equal((await visit(new URL('/other' + callback.search, callback))).status, 404)
  const wrong = new URL(callback)
  wrong.searchParams.set('state', second.params.get('state'))
  assert.equal((await visit(wrong)).status, 400)
  const duplicate = new URL(callback)
  duplicate.searchParams.append('state', 'other')
  assert.equal((await visit(duplicate)).status, 400)
  assert.equal(provider.calls.length, 6)
  assert.equal((await visit(callback)).status, 200)
  assert.equal(await result, bearer.access_token)
  second.cancel()
  await assert.rejects(second.result, /cancelled/)
})

test('denial, invalid issuers and ambiguous codes end sign-in without reflecting errors or exchanging codes', async (t) => {
  for (const modify of [
    (params) => params.set('error', 'access_denied'),
    (params) => params.delete('iss'),
    (params) => params.set('iss', issuer + '.example'),
    (params) => params.append('code', 'other'),
    (params) => params.delete('code'),
  ]) {
    const provider = linear()
    const { result, callback } = await begin(t, provider)
    modify(callback.searchParams)
    callback.searchParams.set('error_description', 'sensitive')
    const failure = assert.rejects(result, { message: 'Linear sign-in was not completed.' })
    const { status, body } = await visit(callback)
    assert.equal(status, 400)
    assert.doesNotMatch(body, /sensitive|sample-code/)
    await failure
    assert.equal(provider.calls.length, 3)
    await closed(callback)
  }
})

test('discovery fails closed before registration for untrusted URLs or missing PKCE', async () => {
  for (const [endpoint, change] of [
    [protectedResource, { authorization_servers: ['https://mcp.linear.app.example'] }],
    [protectedResource, { resource: issuer + '/mcp' }],
    [authorizationServer, { issuer: issuer + '.example' }],
    [authorizationServer, { authorization_endpoint: 'https://mcp.linear.app@example.org/authorize' }],
    [authorizationServer, { registration_endpoint: 'http://mcp.linear.app/register' }],
    [authorizationServer, { token_endpoint: issuer + ':444/token' }],
    [authorizationServer, { code_challenge_methods_supported: ['plain'] }],
    [authorizationServer, { code_challenge_methods_supported: 'S256' }],
  ]) {
    const provider = linear()
    Object.assign(provider.responses[endpoint], change)
    await assert.rejects(beginLinear({ fetch: provider.fetch }), /Could not start/)
    assert.equal(provider.calls.at(-1).url, endpoint)
  }
})

test('registration errors and redirects close the listener without disclosing the response', async () => {
  for (const response of [
    () => Response.redirect('https://example.org/'),
    () => {
      throw new Error('sensitive')
    },
    { client_id: '', client_secret: 'sensitive' },
    { client_id: 'id', redirect_uris: ['https://example.org/'] },
  ]) {
    const provider = linear({ [register]: response })
    await assert.rejects(beginLinear({ fetch: provider.fetch }), {
      message: 'Could not start read-only Linear sign-in.',
    })
    const registration = provider.calls.at(-1)
    assert.equal(registration.url, register)
    await closed(new URL(JSON.parse(registration.body).redirect_uris[0]))
  }
})

test('exchange rejects overbroad scopes, invalid tokens and provider errors safely', async (t) => {
  for (const response of [
    { ...bearer, scope: 'read write' },
    { ...bearer, error: 'sensitive' },
    { ...bearer, access_token: 'invalid\r\ntoken' },
    { ...bearer, token_type: 'other' },
    () => Response.json({ error: 'sensitive' }, { status: 400 }),
    () => {
      throw new Error('sensitive')
    },
  ]) {
    const { callback, result } = await begin(t, linear({ [token]: response }))
    const failure = assert.rejects(result, { message: 'Could not obtain a read-only Linear access token.' })
    await visit(callback)
    await failure
    await closed(callback)
  }
})

test('abort during registration closes the reserved callback port immediately', async () => {
  const controller = new AbortController()
  const pending = Promise.withResolvers()
  const provider = linear({
    [register]: (options) => {
      pending.resolve(options)
      return new Promise(() => {})
    },
  })
  const setup = beginLinear({ signal: controller.signal, fetch: provider.fetch })
  const registration = await pending.promise
  controller.abort(new Error('sensitive'))
  await assert.rejects(setup, { message: 'Linear sign-in was cancelled.' })
  assert.equal(registration.signal.aborted, true)
  await closed(new URL(JSON.parse(registration.body).redirect_uris[0]))
})

test('abort works before setup and during a stalled exchange and removes listeners', async (t) => {
  const controller = new AbortController()
  const provider = linear({ [token]: () => new Promise(() => {}) })
  await assert.rejects(
    beginLinear({ signal: AbortSignal.abort('sensitive'), fetch: provider.fetch }),
    /cancelled/,
  )
  assert.equal(provider.calls.length, 0)
  const { callback, result, cancel } = await begin(t, provider, controller.signal)
  await visit(callback)
  await closed(callback)
  const exchange = provider.calls.at(-1)
  assert.equal(exchange.url, token)
  controller.abort(new Error('sensitive'))
  cancel()
  await assert.rejects(result, { message: 'Linear sign-in was cancelled.' })
  assert.equal(exchange.signal.aborted, true)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})

test('five-minute deadline covers setup and closes idle callback sockets', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stalled = linear({ [protectedResource]: () => new Promise(() => {}) })
  const setup = beginLinear({ fetch: stalled.fetch })
  t.mock.timers.tick(300_000)
  await assert.rejects(setup, /timed out/)
  assert.equal(stalled.calls[0].signal.aborted, true)

  const { result, callback } = await begin(t, linear())
  const socket = connect(Number(callback.port), callback.hostname)
  await once(socket, 'connect')
  // Closing a just-connected socket may deliver either EOF or a reset.
  const disconnected = new Promise((resolve, reject) => {
    socket.once('close', resolve)
    socket.once('error', (error) => {
      if (error.code !== 'ECONNRESET') reject(error)
    })
  })
  t.mock.timers.tick(300_000)
  await assert.rejects(result, /timed out/)
  await disconnected
  await closed(callback)
})
