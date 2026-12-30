import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'

const issuer = 'https://mcp.linear.app'
const resource = issuer + '/mcp/readonly'
const callback = '/oauth/linear/callback'
const cancelled = 'Linear sign-in was cancelled.'

function supports(values, required) {
  return Array.isArray(values) && values.includes(required)
}

async function discover(request) {
  const metadata = await request(issuer + '/.well-known/oauth-protected-resource/mcp/readonly')
  if (
    metadata.resource !== resource ||
    !supports(metadata.authorization_servers, issuer) ||
    !supports(metadata.scopes_supported, 'read')
  )
    throw new Error()

  // Pin the endpoints too. Discovery must never choose a new destination for a code or verifier.
  const auth = await request(issuer + '/.well-known/oauth-authorization-server')
  if (
    auth.issuer !== issuer ||
    auth.authorization_endpoint !== issuer + '/authorize' ||
    auth.registration_endpoint !== issuer + '/register' ||
    auth.token_endpoint !== issuer + '/token' ||
    !supports(auth.code_challenge_methods_supported, 'S256') ||
    !supports(auth.token_endpoint_auth_methods_supported, 'none')
  )
    throw new Error()
  return auth
}

async function register(request, endpoint, redirect) {
  const client = await request(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Relay',
      redirect_uris: [redirect],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'read',
    }),
  })
  if (
    typeof client.client_id !== 'string' ||
    !client.client_id.trim() ||
    (client.token_endpoint_auth_method !== undefined && client.token_endpoint_auth_method !== 'none') ||
    (client.redirect_uris !== undefined &&
      (client.redirect_uris.length !== 1 || client.redirect_uris[0] !== redirect))
  )
    throw new Error()
  return client.client_id
}

function reply(res, status, message) {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    connection: 'close',
  })
  res.end(message)
}

export async function beginLinear({ signal, fetch = globalThis.fetch } = {}) {
  if (signal?.aborted) throw new Error(cancelled)
  const controller = new AbortController()
  const { promise: result, resolve, reject } = Promise.withResolvers()
  const verifier = randomBytes(32).toString('base64url')
  const state = randomBytes(32).toString('base64url')
  const server = createServer(handleCallback)
  const cancel = () => finish(cancelled)
  const timer = setTimeout(() => finish('Linear sign-in timed out.'), 5 * 60_000)
  signal?.addEventListener('abort', cancel, { once: true })
  server.on('error', () => finish('Could not receive the Linear sign-in callback.'))
  let auth, redirect, clientId
  let consumed = false

  function finish(error, token) {
    if (controller.signal.aborted) return
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    controller.abort() // Stops both the listener and any in-flight fetch.
    server.closeAllConnections()
    if (error) reject(new Error(error))
    else resolve(token)
  }

  async function request(url, options) {
    controller.signal.throwIfAborted()
    const response = await fetch(url, { ...options, redirect: 'error', signal: controller.signal })
    if (!response.ok || response.redirected) throw new Error()
    return response.json()
  }

  async function start() {
    auth = await discover(request)
    controller.signal.throwIfAborted()
    server.listen({ port: 0, host: '127.0.0.1', signal: controller.signal })
    await once(server, 'listening', { signal: controller.signal })
    redirect = new URL(`http://127.0.0.1:${server.address().port}${callback}`)
    clientId = await register(request, auth.registration_endpoint, redirect.href)
    const url = new URL(auth.authorization_endpoint)
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirect.href,
      resource,
      scope: 'read',
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    })
    return url.href
  }

  async function handleCallback(req, res) {
    if (
      !clientId ||
      consumed ||
      req.method !== 'GET' ||
      req.headers.host !== redirect.host ||
      !req.url.startsWith(callback + '?')
    )
      return reply(res, 404, 'Unknown callback.')
    const params = new URLSearchParams(req.url.slice(callback.length + 1))
    if (params.getAll('state').length !== 1 || params.get('state') !== state)
      return reply(res, 400, 'Invalid Linear sign-in state.')

    consumed = true
    const code = params.get('code')
    if (
      params.has('error') ||
      !code ||
      params.getAll('code').length !== 1 ||
      ((auth.authorization_response_iss_parameter_supported || params.has('iss')) &&
        (params.getAll('iss').length !== 1 || params.get('iss') !== issuer))
    ) {
      reply(res, 400, 'Linear sign-in was not completed. Return to Relay to try again.')
      return finish('Linear sign-in was not completed.')
    }
    reply(res, 200, 'Return to Relay to check your Linear connection. You can close this tab.')
    server.close()
    try {
      const token = await request(auth.token_endpoint, {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          redirect_uri: redirect.href,
          resource,
          code,
          code_verifier: verifier,
        }),
      })
      if (
        token.error !== undefined ||
        typeof token.access_token !== 'string' ||
        !/^[A-Za-z0-9._~+\/-]+=*$/.test(token.access_token) ||
        token.token_type?.toLowerCase() !== 'bearer' ||
        (token.scope !== undefined && token.scope !== 'read')
      )
        throw new Error()
      finish(null, token.access_token)
    } catch {
      finish('Could not obtain a read-only Linear access token.')
    }
  }

  // Include discovery and registration in the same cancellation and timeout budget.
  try {
    const url = await Promise.race([start(), result])
    return { url, result, cancel }
  } catch {
    finish('Could not start read-only Linear sign-in.')
    return result
  }
}
