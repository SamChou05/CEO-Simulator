import dns from 'node:dns'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'

const versions = ['2025-11-25', '2025-06-18', '2025-03-26']
const maxBytes = 2 * 1024 * 1024
const maxPages = 20
const maxTools = 1000

// Only errors constructed here may cross the transport boundary. Parser, socket,
// DNS and remote RPC errors may contain credentials, arguments or response text.
class McpError extends Error {}

const reserved = new BlockList()
const unicast = new BlockList()
unicast.addSubnet('2000::', 3, 'ipv6')
// Exclude IANA special-purpose blocks (including translation/tunnel prefixes),
// multicast, and the Azure platform virtual address.
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '168.63.129.16/32',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.31.196.0/24',
  '192.52.193.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '192.175.48.0/24',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '2620:4f:8000::/48',
  '3fff::/20',
]) {
  const [address, bits] = cidr.split('/')
  reserved.addSubnet(address, Number(bits), isIP(address) === 4 ? 'ipv4' : 'ipv6')
}

function publicAddress(address) {
  if (isIP(address) === 4) return !reserved.check(address)
  return (
    isIP(address) === 6 &&
    !address.includes('%') &&
    unicast.check(address, 'ipv6') &&
    !reserved.check(address, 'ipv6')
  )
}

export function validateEndpoint(url) {
  const invalid = new McpError(
    'Use a public HTTPS MCP URL on port 443 without credentials, query or fragment.',
  )
  const value = typeof url === 'string' ? url.trim() : ''
  if (
    value.length > 4096 ||
    !/^https:\/\/[^/]+/i.test(value) ||
    /[\\?#\x00-\x1f\x7f]/.test(value) ||
    value.split('/')[2].includes('@')
  )
    throw invalid
  const endpoint = URL.parse(value)
  if (!endpoint || endpoint.port || endpoint.username || endpoint.password) throw invalid
  const host = endpoint.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host)) {
    if (!publicAddress(host)) throw invalid
  } else {
    const name = host.replace(/\.$/, '')
    if (
      !name.includes('.') ||
      name.length > 253 ||
      /\.(localhost|local|internal|lan|home|arpa|onion)$/i.test(name) ||
      name.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    )
      throw invalid
    endpoint.hostname = name
  }
  return endpoint.href
}

// Run inside the socket's lookup so the checked IP is the one actually used.
// Keep the URL hostname for Host, SNI and certificate verification.
function publicLookup(host, options, done) {
  dns.lookup(host, { all: true }, (error, records) => {
    if (error || !records?.length || records.some(({ address }) => !publicAddress(address))) {
      return done(new McpError('The MCP server did not resolve to public addresses.'))
    }
    const record = records.find(({ family }) => family === 4) ?? records[0]
    if (options.all) return done(null, [record])
    done(null, record.address, record.family)
  })
}

function request(endpoint, headers, body, signal) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      endpoint,
      {
        method: body ? 'POST' : 'DELETE',
        agent: false,
        rejectUnauthorized: true,
        lookup: publicLookup,
        headers,
        signal,
      },
      resolve,
    )
    req.on('error', reject)
    req.end(body)
  })
}

function invalidResponse() {
  return new McpError('Invalid MCP server response.')
}

function parse(text) {
  try {
    return JSON.parse(text)
  } catch {
    throw invalidResponse()
  }
}

// SSE fields can span TCP chunks, including split UTF-8 and CRLF pairs.
async function* messages(response, budget) {
  const type = response.headers['content-type']?.split(';')[0].trim().toLowerCase()
  if (type !== 'application/json' && type !== 'text/event-stream') throw invalidResponse()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let pending = ''
  let afterCR = false
  let data = []
  for await (const chunk of response) {
    bytes += chunk.length
    budget.left -= chunk.length
    if (bytes > maxBytes || budget.left < 0) throw new McpError('MCP response size limit exceeded.')
    let text = decoder.decode(chunk, { stream: true })
    if (type === 'application/json') {
      pending += text
      continue
    }
    if (!text) continue
    if (afterCR && text.startsWith('\n')) text = text.slice(1)
    afterCR = text.endsWith('\r')
    const lines = text.split(/\r\n|[\r\n]/)
    lines[0] = pending + lines[0]
    pending = lines.pop()
    for (const line of lines) {
      if (line === '') {
        const event = data.join('\n')
        data = []
        if (event.trim()) yield parse(event)
      } else if (line === 'data' || line.startsWith('data:')) {
        data.push(line.slice(5).replace(/^ /, ''))
      }
    }
  }
  if (type === 'application/json') yield parse(pending + decoder.decode())
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
}

export async function openMcp(url, { token, signal } = {}) {
  const endpoint = validateEndpoint(url)
  if (token != null && (typeof token !== 'string' || !/^[!-~]{0,8192}$/.test(token))) {
    throw new McpError('Invalid MCP bearer token.')
  }
  const closed = new AbortController()
  const lifetime = signal ? AbortSignal.any([signal, closed.signal]) : closed.signal
  const deadline = (ms) => AbortSignal.any([lifetime, AbortSignal.timeout(ms)])
  let session
  let version
  let sequence = 0
  let closing

  async function send(message, active, budget = { left: maxBytes }) {
    let response
    try {
      active.throwIfAborted()
      const headers = { Accept: 'application/json, text/event-stream' }
      if (token) headers.Authorization = 'Bearer ' + token
      if (session) headers['Mcp-Session-Id'] = session
      if (version) headers['MCP-Protocol-Version'] = version
      const body = message && JSON.stringify({ jsonrpc: '2.0', ...message })
      if (body) {
        headers['Content-Type'] = 'application/json'
        headers['Content-Length'] = Buffer.byteLength(body)
        if (headers['Content-Length'] > maxBytes) throw new McpError('MCP request size limit exceeded.')
      }
      response = await request(endpoint, headers, body, active)
      active.throwIfAborted()
      const status = response.statusCode
      if (status < 200 || status >= 300) {
        if (session && status === 404) {
          // Do not replay a potentially side-effecting call. Reconnect on the next open.
          session = undefined
          closed.abort()
          throw new McpError('MCP session expired. Reconnect to the server.')
        }
        const error = new McpError(
          status === 401 ? 'MCP authorization required.' : `MCP server returned HTTP ${status}.`,
        )
        error.status = status
        throw error
      }
      if (!message?.method || message.id === undefined) return
      if (message.method === 'initialize') {
        const id = response.headers['mcp-session-id']
        if (id !== undefined && !/^[!-~]{1,1024}$/.test(id)) throw invalidResponse()
        session = id
      }
      let requests = 0
      for await (const packet of messages(response, budget)) {
        active.throwIfAborted()
        if (!object(packet) || packet.jsonrpc !== '2.0') throw invalidResponse()
        if (typeof packet.method === 'string') {
          if (packet.id === undefined) continue
          if (++requests > 8 || !(typeof packet.id === 'string' || Number.isSafeInteger(packet.id)))
            throw invalidResponse()
          const reply =
            packet.method === 'ping'
              ? { result: {} }
              : { error: { code: -32601, message: 'Method not found' } }
          await send({ id: packet.id, ...reply }, active)
          continue
        }
        if (packet.id !== message.id) throw invalidResponse()
        if ('error' in packet) throw new McpError('MCP server rejected the request.')
        if (!object(packet.result)) throw invalidResponse()
        return packet.result
      }
      throw invalidResponse()
    } catch (error) {
      if (error instanceof McpError) throw error
      if (active.aborted) {
        if (active.reason?.name === 'TimeoutError') throw new McpError('MCP request timed out.')
        throw new DOMException('MCP request cancelled.', 'AbortError')
      }
      throw new McpError('Could not complete the MCP request.')
    } finally {
      response?.destroy()
    }
  }

  async function rpc(method, params, active, budget) {
    const id = ++sequence
    const started = !active.aborted
    try {
      return await send({ id, method, params }, active, budget)
    } catch (error) {
      if (started && active.aborted && method !== 'initialize' && !closed.signal.aborted) {
        const notice = { method: 'notifications/cancelled', params: { requestId: id } }
        await send(notice, AbortSignal.timeout(1500)).catch(() => {})
      }
      throw error
    }
  }

  async function close() {
    if (!closing) {
      closed.abort()
      closing = session ? send(undefined, AbortSignal.timeout(2000)).catch(() => {}) : Promise.resolve()
    }
    await closing
  }

  try {
    const active = deadline(30_000)
    const init = await rpc(
      'initialize',
      {
        protocolVersion: versions[0],
        capabilities: {},
        clientInfo: { name: 'Relay', version: '0.1.0' },
      },
      active,
    )
    if (!versions.includes(init.protocolVersion)) throw new McpError('Unsupported MCP protocol version.')
    version = init.protocolVersion
    await send({ method: 'notifications/initialized' }, active)
  } catch (error) {
    await close()
    throw error
  }

  async function list() {
    const tools = []
    const seen = new Set()
    const active = deadline(30_000)
    const budget = { left: 2 * maxBytes }
    let cursor
    for (let page = 0; page < maxPages; page++) {
      const result = await rpc('tools/list', { cursor }, active, budget)
      if (!Array.isArray(result.tools)) throw invalidResponse()
      if (tools.length + result.tools.length > maxTools) throw new McpError('MCP tool count limit exceeded.')
      tools.push(...result.tools)
      cursor = result.nextCursor
      if (cursor == null) return tools
      if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) throw invalidResponse()
      seen.add(cursor)
    }
    throw new McpError('MCP tool page limit exceeded.')
  }

  async function call(name, args = {}) {
    if (!name || typeof name !== 'string' || !object(args)) throw new McpError('Invalid MCP tool request.')
    return rpc('tools/call', { name, arguments: args }, deadline(60_000))
  }

  return { list, call, close }
}
