import { startTrace } from '../traces.mjs'
import { isDeepStrictEqual } from 'node:util'
import { randomUUID, createHash } from 'node:crypto'
import { hasSpace } from '../desk-spaces.mjs'
import { blockedPaneText } from '../pane-sharing.mjs'
import { privateText } from '../files/private.mjs'
import { openMcp, validateEndpoint } from './transport.mjs'
import { beginLinear } from './linear.mjs'

const linear = 'https://mcp.linear.app/mcp/readonly'
const learn = 'https://learn.microsoft.com/api/mcp'
const plain = (value) => value && Object.getPrototypeOf(value) === Object.prototype
const digest = (value) => createHash('sha256').update(value).digest('hex')
const unsafe = /[\p{Cc}\p{Cs}\p{Bidi_Control}]/u
const commands = {
  list: [],
  connect: ['url', 'name', 'token?'],
  authorize: [],
  poll: ['id'],
  cancel: ['id'],
  permissions: ['id', 'revision', 'enabled'],
  refresh: ['id', 'revision'],
  disconnect: ['id', 'revision'],
  call: ['id', 'revision', 'tool', 'args'],
}
class IntegrationError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}
function fail(message = 'Check the integration request.', status) {
  throw new IntegrationError(message, status)
}
function stale() {
  fail('This connection changed. Refresh and try again.', 409)
}
function check(body, db) {
  if (
    !plain(body) ||
    typeof body.action !== 'string' ||
    !Object.hasOwn(commands, body.action) ||
    !(body.space === 'coding' || hasSpace(db, body.space))
  )
    fail()
  const fields = ['space', 'action', ...commands[body.action]]
  if (
    fields.some((field) => !field.endsWith('?') && !Object.hasOwn(body, field)) ||
    Object.keys(body).some((key) => !fields.some((field) => field.replace(/\?$/, '') === key))
  )
    fail()
  if ('id' in body && (typeof body.id !== 'string' || body.id.length !== 36)) fail()
  if ('revision' in body && !Number.isSafeInteger(body.revision)) fail()
}

function catalog(raw, url, token) {
  if (!Array.isArray(raw) || raw.length > 500) fail('Could not read this server’s tools.')
  const names = new Set()
  const tools = []
  let size = 0
  for (const item of raw) {
    if (!plain(item) || typeof item.name !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(item.name)) continue
    if (names.has(item.name)) fail('The server returned duplicate tool names.')
    names.add(item.name)
    // The dedicated Linear endpoint enforces read scope itself. Custom
    // descriptors are only hints and always require explicit user approval.
    if (
      item.annotations?.destructiveHint === true ||
      item.annotations?.readOnlyHint === false ||
      (url !== linear && item.annotations?.readOnlyHint !== true)
    )
      continue
    // A URL fetch cannot run with Relay's no-URL input policy.
    if (url === learn && !['microsoft_docs_search', 'microsoft_code_sample_search'].includes(item.name))
      continue
    if (!plain(item.inputSchema) || item.inputSchema.type !== 'object') continue
    const tool = {
      name: item.name,
      description: typeof item.description === 'string' ? item.description.slice(0, 800) : '',
      inputSchema: item.inputSchema,
      enabled: false,
    }
    const encoded = JSON.stringify(tool)
    if (
      encoded.length > 32000 ||
      privateText(encoded) ||
      (token && encoded.includes(token)) ||
      /[\p{Bidi_Control}]/u.test(encoded)
    )
      continue
    size += encoded.length
    if (size > 500000) fail('This tool catalog is too large. Choose a more narrowly scoped server.')
    tools.push(tool)
  }
  return tools
}

function readable(text, url) {
  try {
    const parsed = JSON.parse(text)
    // Render public search results as passages. Keep arbitrary structured
    // tool responses as indented plain text, never active HTML or links.
    if (
      url === learn &&
      Array.isArray(parsed?.results) &&
      parsed.results.length &&
      parsed.results.every((row) => typeof row?.title === 'string' && typeof row.content === 'string')
    )
      return parsed.results
        .map(
          ({ title, content }) =>
            title + '\n' + content.replace(/\[([^\]\n]*)\]\(https?:\/\/[^)]+\)/gi, '$1'),
        )
        .join('\n\n')
    if (plain(parsed) || Array.isArray(parsed)) return JSON.stringify(parsed, null, 2)
  } catch {
    /* Plain text from the server. */
  }
  return text
}

function output(result, token, url) {
  if (!plain(result) || result.isError)
    fail('The app could not complete this read. Check the inputs and try again.')
  let text = Array.isArray(result.content)
    ? result.content
        .filter((item) => item?.type === 'text' && typeof item.text === 'string')
        .map((item) => item.text)
        .join('\n')
        .trim()
    : ''
  if (!text && plain(result.structuredContent)) text = JSON.stringify(result.structuredContent, null, 2)
  if (!text) fail('The app returned no readable text. Try a different query.')
  if (text.length > 500000) fail('Too many results. Narrow your search.')
  if ((token && text.includes(token)) || privateText(text))
    fail('Result hidden because it may contain a credential.')
  text = readable(text, url)
  if (text.length > 500000 || (token && text.includes(token)))
    fail('Narrow your search to safe text results.')
  text = text.replace(/(?:https?:\/\/|\bwww\.)[^\s<>"'\x60]+/giu, '[link omitted]')
  if (blockedPaneText(text)) fail('Result hidden because it contains sensitive or unsupported data.')
  if (text.length > 40000)
    text = text.slice(0, 39900).toWellFormed() + '\n[Shortened. Narrow the search for more detail.]'
  return text
}

// Only a bookmark survives a restart. Tool grants, discovery metadata,
// OAuth and bearer credentials and read receipts stay in this host process.
export function integrationService(db, { open = openMcp, authorize = beginLinear, clock = Date.now } = {}) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS mcp_connections (id TEXT PRIMARY KEY, space TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL, revision INTEGER NOT NULL, UNIQUE(space,url))',
  )
  const states = new Map(),
    flows = new Map(),
    receipts = new Map()
  const rows = db.prepare('SELECT * FROM mcp_connections WHERE space=? ORDER BY rowid')
  const byId = db.prepare('SELECT * FROM mcp_connections WHERE space=? AND id=?')
  const byUrl = db.prepare('SELECT * FROM mcp_connections WHERE space=? AND url=?')
  function list(space) {
    return {
      connections: rows.all(space).map((row) => {
        const state = states.get(row.id)
        return { ...row, status: state ? 'connected' : 'disconnected', tools: state?.tools ?? [] }
      }),
    }
  }
  function active(row) {
    if (byId.get(row.space, row.id)?.revision !== row.revision) stale()
    return states.get(row.id)
  }
  function release(id) {
    states.get(id)?.abort.abort()
    states.delete(id)
    for (const [key, r] of receipts) if (r.id === id) receipts.delete(key)
  }
  function set(row, next) {
    if (
      !db
        .prepare(
          'UPDATE mcp_connections SET revision=revision+1, name=? WHERE id=? AND space=? AND revision=?',
        )
        .run(row.name, row.id, row.space, row.revision).changes
    )
      stale()
    release(row.id)
    if (next) states.set(row.id, { ...next, abort: new AbortController() })
  }

  async function remote(row, state, signal, run) {
    const stop = AbortSignal.any([signal, state.abort.signal, AbortSignal.timeout(30000)])
    let client
    try {
      client = await open(row.url, { token: state.token, signal: stop })
      const tools = catalog(await client.list(), row.url, state.token)
      stop.throwIfAborted()
      const result = await run(tools, client)
      stop.throwIfAborted()
      return result
    } catch (error) {
      if (error instanceof IntegrationError) throw error
      if (error?.status === 401 || error?.status === 403) {
        if (states.get(row.id) === state) set(row)
        fail('Access denied. Reconnect this app and check its permissions.', 401)
      }
      if (stop.aborted) fail('This request stopped. Check the connection and try again.', 409)
      fail('Could not read this MCP server. Check the address and connection, then retry.', 502)
    } finally {
      try {
        await client?.close()
      } catch {
        /* A failed session close cannot change a completed read. */
      }
    }
  }
  async function connect(space, name, url, token, signal) {
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 64 ||
      unsafe.test(name) ||
      blockedPaneText(name)
    )
      fail('Choose a short app name without credentials or links.')
    if (typeof url !== 'string' || url.length > 1024 || privateText(url) || unsafe.test(url))
      fail('Enter a public HTTPS server address.')
    if (
      token !== undefined &&
      (typeof token !== 'string' ||
        !/^[a-zA-Z0-9._~+\/-]{1,8192}=*$/.test(token) ||
        token.length > 8192 ||
        url.includes(token) ||
        name.includes(token))
    )
      fail('Use the token field only for a valid access token.')
    try {
      url = validateEndpoint(url)
    } catch {
      fail('Use a public HTTPS address without credentials, query parameters or fragments.')
    }
    const before = byUrl.get(space, url)
    if (before && states.has(before.id))
      fail('This server is already connected. Refresh its tools or disconnect first.', 409)
    const row = {
      id: before?.id ?? randomUUID(),
      space,
      url,
      name: name.trim(),
      revision: before?.revision ?? 1,
    }
    const state = { token, abort: new AbortController() }
    const tools = await remote(row, state, signal, (tools) => tools)
    if (signal.aborted) stale()
    if (!tools.length) fail('No supported read tools found. Custom tools must declare readOnlyHint.')
    if (before) set(row, { ...state, tools })
    else {
      if (rows.all(space).length >= 20) fail('Remove a connection before adding another.')
      if (
        !db
          .prepare('INSERT OR IGNORE INTO mcp_connections (id,space,name,url,revision) VALUES (?,?,?,?,1)')
          .run(row.id, space, row.name, url).changes
      )
        stale()
      states.set(row.id, { ...state, tools })
    }
    return list(space)
  }

  function end(flow) {
    clearTimeout(flow.timer)
    flows.delete(flow.space)
    flow.abort.abort()
    flow.auth?.cancel()
  }
  async function start(space, signal) {
    if (flows.has(space)) fail('A sign-in is already in progress for this workspace.', 409)
    const flow = { space, id: randomUUID(), abort: new AbortController() }
    flows.set(space, flow)
    flow.timer = setTimeout(() => end(flow), 300000)
    flow.timer.unref()
    try {
      const auth = await authorize({ signal: AbortSignal.any([signal, flow.abort.signal]) })
      flow.auth = auth
      auth.result.then(
        (token) => {
          flow.token = token
          flow.ready = true
        },
        () => {
          flow.ready = true
        },
      )
      if (signal.aborted || flow.abort.signal.aborted) throw Error()
      return { id: flow.id, url: auth.url }
    } catch {
      if (flows.get(space) === flow) end(flow)
      fail('Could not start Linear sign-in. Check your connection and retry.', 502)
    }
  }

  async function execute(body, signal) {
    check(body, db)
    const { space, action, id, revision } = body
    if (action === 'list') return list(space)
    if (action === 'connect') return connect(space, body.name, body.url, body.token, signal)
    if (action === 'authorize') return start(space, signal)
    if (action === 'cancel' || action === 'poll') {
      const flow = flows.get(space)
      if (!flow || flow.id !== id) fail('Sign-in expired. Try connecting again.', 409)
      if (action === 'cancel') {
        end(flow)
        return list(space)
      }
      if (!flow.ready || flow.completing) return { pending: true }
      flow.completing = true
      try {
        if (!flow.token) fail('Linear sign-in was cancelled or denied. Try connecting again.', 401)
        return await connect(
          space,
          'Linear',
          linear,
          flow.token,
          AbortSignal.any([signal, flow.abort.signal]),
        )
      } finally {
        if (flows.get(space) === flow) end(flow)
      }
    }

    const row = byId.get(space, id)
    if (!row || row.revision !== revision) stale()
    if (action === 'disconnect') {
      db.prepare('DELETE FROM mcp_connections WHERE id=? AND space=?').run(id, space)
      release(id)
      return list(space)
    }
    const state = states.get(id)
    if (!state) fail('Reconnect this app to continue.', 409)
    if (action === 'permissions') {
      const { enabled } = body
      if (
        !Array.isArray(enabled) ||
        enabled.length > state.tools.length ||
        new Set(enabled).size !== enabled.length ||
        enabled.some((name) => !state.tools.some((tool) => tool.name === name))
      )
        fail('Choose available read tools.')
      set(row, {
        token: state.token,
        tools: state.tools.map((tool) => ({ ...tool, enabled: enabled.includes(tool.name) })),
      })
      return list(space)
    }
    if (action === 'refresh') {
      const tools = await remote(row, state, signal, (tools) => tools)
      active(row)
      set(row, { token: state.token, tools })
      return list(space)
    }

    const descriptor = state.tools.find((tool) => tool.name === body.tool && tool.enabled)
    if (!descriptor) fail('Enable this read tool in Integrations first.', 403)
    const args = JSON.stringify(body.args)
    if (
      !plain(body.args) ||
      args.length > 16000 ||
      blockedPaneText(args) ||
      (state.token && args.includes(state.token))
    )
      fail('Use a JSON object without links or credentials, up to 16,000 characters.')
    const trace = startTrace(db, space, { provider: 'mcp', operation: 'read', coverage: 'events' })
    const target = { tool: 'mcp', item: JSON.stringify([id, descriptor.name]), revision }
    let called = false
    try {
      const text = await remote(row, state, signal, async (tools, client) => {
        active(row)
        const fresh = tools.find((tool) => tool.name === descriptor.name)
        if (!fresh || !isDeepStrictEqual(fresh, { ...descriptor, enabled: false })) {
          set(row, { token: state.token, tools })
          fail('The tools changed. Review permissions again in Integrations.', 409)
        }
        called = true
        trace.event('tool.started', target)
        return output(await client.call(body.tool, body.args), state.token, row.url)
      })
      active(row)
      if (signal.aborted) fail('This request stopped. Check the connection and try again.', 409)
      const receipt = randomUUID()
      // Expire across the host, cap each workspace independently.
      const local = []
      for (const [key, read] of receipts) {
        if (read.expires <= clock()) receipts.delete(key)
        else if (read.space === space) local.push(key)
      }
      if (local.length >= 256) receipts.delete(local[0])
      receipts.set(receipt, { space, id, revision, hash: digest(text), expires: clock() + 30 * 60000 })
      trace.event('tool.succeeded', target)
      trace.event('result.received', { tool: 'mcp', item: receipt })
      trace.end('succeeded')
      return { text, receipt }
    } catch (error) {
      if (called) trace.event('tool.failed', target)
      trace.end(signal.aborted || state.abort.signal.aborted ? 'cancelled' : 'failed')
      throw error
    }
  }
  return {
    async request(body, signal = new AbortController().signal) {
      try {
        return await execute(body, signal)
      } catch (error) {
        if (error instanceof IntegrationError) throw error
        fail('Integrations unavailable. Refresh and retry.', 500)
      }
    },
    verify(space, receipt, text) {
      const record = receipts.get(receipt)
      return (
        !!record &&
        record.space === space &&
        record.expires > clock() &&
        states.has(record.id) &&
        byId.get(space, record.id)?.revision === record.revision &&
        record.hash === digest(text)
      )
    },
  }
}
