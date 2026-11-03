import { geminiCatalog, selectGemini } from './models.mjs'
import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { failure, identifier, record, stdio } from './stdio.mjs'

const stopReasons = new Set(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled'])
const absolute = (path) =>
  typeof path === 'string' && path.length <= 4096 && isAbsolute(path) && !path.includes('\0')
const duration = (ms) => Number.isSafeInteger(ms) && ms > 0 && ms <= 3600000
const options = new Set([
  'executable',
  'accountId',
  'home',
  'cwd',
  'launch',
  'timeoutMs',
  'promptTimeoutMs',
  'textOnly',
])

// Never opt into auto-approval, including a mode restored with a session.
// The CLI's own permission rules still apply even in default mode.
function supportedMode(data) {
  const mode = data.modes?.currentModeId ?? data.currentModeId
  if (mode !== undefined && mode !== 'default') return false
  const config = data.configOptions
  return (
    config === undefined ||
    (Array.isArray(config) &&
      config.every(
        (item) => (item?.id !== 'mode' && item?.category !== 'mode') || item.currentValue === 'default',
      ))
  )
}

function capabilities({ protocolVersion, agentInfo, agentCapabilities }) {
  const name = 'Antigravity ACP Server'
  if (
    protocolVersion !== 1 ||
    (agentInfo?.name !== name && agentInfo?.title !== name) ||
    !record(agentCapabilities)
  )
    throw failure('unsupported_client')
  const optional = agentCapabilities.sessionCapabilities
  return Object.freeze({
    newSession: true,
    text: true,
    cancel: true,
    resumeSession: record(optional?.resume),
    closeSession: record(optional?.close),
  })
}

// One explicitly supplied CLI executable per native session. The account ID is
// an opaque Relay routing key. ACP does not verify the signed-in identity.
export async function connectAntigravity(config) {
  if (!record(config)) throw failure('invalid')
  if (Object.keys(config).some((key) => !options.has(key))) throw failure('unsupported')
  const {
    executable,
    accountId,
    home,
    cwd,
    launch = spawn,
    timeoutMs = 10000,
    promptTimeoutMs = 300000,
  } = config
  if (
    !absolute(executable) ||
    !absolute(home) ||
    !absolute(cwd) ||
    !identifier(accountId) ||
    !duration(timeoutMs) ||
    !duration(promptTimeoutMs)
  )
    throw failure('invalid')
  let child
  try {
    child = launch(executable, ['acp'], {
      cwd,
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
    })
  } catch {
    throw failure('unsupported_client')
  }
  let session, turn, features, closing, setup
  let started = false
  const rpc = stdio(child, timeoutMs, update, deny)
  try {
    const result = await rpc.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'Relay', version: '0.1.0' },
    })
    features = capabilities(result)
    if (rpc.closed) throw failure('unsupported_client')
  } catch (error) {
    rpc.close()
    throw error
  }

  function update(params, prompting) {
    if (!session || params?.sessionId !== session.sessionId) return
    const delta = params.update
    if (delta && !supportedMode(delta)) return rpc.close('unsupported')
    if (config.textOnly && ['tool_call', 'tool_call_update'].includes(delta?.sessionUpdate)) {
      rpc.cancel(session.sessionId)
      return rpc.close('unsupported')
    }
    if (!prompting || delta?.sessionUpdate !== 'agent_message_chunk') return
    const { type, text } = delta.content ?? {}
    if (type !== 'text') return rpc.close('unsupported')
    if (typeof text !== 'string') return rpc.close('protocol')
    turn.size += Buffer.byteLength(text)
    if (turn.size > 1024 * 1024) return rpc.close('limit')
    turn.parts.push(text)
  }

  function deny(params) {
    if (params?.sessionId !== session.sessionId) return
    turn.denied++
    const options = Array.isArray(params.options) ? params.options : []
    const id = options.find((option) => option?.kind === 'reject_once')?.optionId
    if (identifier(id) && options.filter((o) => o?.optionId === id).length === 1)
      return { outcome: 'selected', optionId: id }
    // Never choose an allow option or a persistent change to CLI policy.
    rpc.cancel(session.sessionId)
  }

  async function open(id) {
    if (rpc.closed) throw failure('closed')
    if (started) throw failure('busy')
    started = true
    const params = { cwd, mcpServers: [] }
    const result = id
      ? await rpc.request('session/resume', { ...params, sessionId: id })
      : await rpc.request('session/new', params)
    if (!supportedMode(result)) {
      rpc.close()
      throw failure('unsupported')
    }
    const sessionId = id ?? result.sessionId
    if (!identifier(sessionId) || ('sessionId' in result && result.sessionId !== sessionId)) {
      rpc.close()
      throw failure('protocol')
    }
    if (rpc.closed) throw failure('closed')
    setup = result
    session = Object.freeze({ provider: 'antigravity', accountId, cwd, sessionId })
    return session
  }

  async function close() {
    if (rpc.closed) return
    try {
      if (session && !turn && features.closeSession)
        await rpc.request('session/close', { sessionId: session.sessionId })
    } catch (error) {
      if (error.code !== 'session_missing') throw error
    } finally {
      rpc.close()
    }
  }

  return Object.freeze({
    capabilities: features,
    get closed() {
      return rpc.closed
    },
    newSession: () => open(),
    models: () => (setup ? geminiCatalog(setup) : []),
    async select(model, effort) {
      if (!session || turn || closing) throw failure('session_required')
      const configOptions = await selectGemini(setup, model, effort, async (configId, value) => {
        const result = await rpc.request('session/set_config_option', {
          sessionId: session.sessionId,
          configId,
          value,
        })
        if (!supportedMode(result) || !Array.isArray(result.configOptions)) throw failure('unsupported')
        return result.configOptions
      })
      setup = { ...setup, configOptions }
    },
    async resumeSession(binding) {
      if (!features.resumeSession) throw failure('unsupported')
      if (
        binding?.provider !== 'antigravity' ||
        binding.accountId !== accountId ||
        binding.cwd !== cwd ||
        !identifier(binding.sessionId)
      )
        throw failure('binding')
      return open(binding.sessionId)
    },
    async prompt(text) {
      if (closing || rpc.closed) throw failure('closed')
      if (!session) throw failure('session_required')
      if (turn) throw failure('busy')
      if (typeof text !== 'string' || !text.trim()) throw failure('invalid')
      if (Buffer.byteLength(text) > 128 * 1024) throw failure('limit')
      turn = { parts: [], size: 0, denied: 0 }
      try {
        const { stopReason } = await rpc.request(
          'session/prompt',
          { sessionId: session.sessionId, prompt: [{ type: 'text', text }] },
          promptTimeoutMs,
        )
        if (!stopReasons.has(stopReason)) {
          rpc.close()
          throw failure('unsupported')
        }
        return { text: turn.parts.join(''), stopReason, denied: turn.denied }
      } finally {
        turn = undefined
      }
    },
    // Only the prompt response can confirm a cancelled turn.
    cancel: () => !!session && rpc.cancel(session.sessionId),
    close: () => (closing ??= close()),
  })
}
