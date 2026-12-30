import { spawn } from 'node:child_process'
import { privateText } from '../../files/private.mjs'
import { identifier, record, stdio } from '../antigravity/stdio.mjs'

// ACP model selection may use a select control or the older models field.
// Reject ambiguous catalogs, router defaults and unconfirmed selections.
function catalog(result) {
  const controls = (result.configOptions ?? []).filter((o) => o.id === 'model' || o.category === 'model')
  const [control] = controls
  if (controls.length > 1 || (control && control.type !== 'select')) throw new Error()
  const options = control
    ? control.options.flatMap((o) => o.options ?? [o]).map((o) => o.value)
    : (result.models?.availableModels ?? []).map((o) => o.modelId)
  if (options.length > 256 || new Set(options).size !== options.length) throw new Error()
  const models = options
    .filter(
      (id) =>
        typeof id === 'string' &&
        /^[a-z0-9][a-z0-9._:/+-]{0,119}$/i.test(id) &&
        !/^(auto|default)$/i.test(id) &&
        !privateText(id),
    )
    .map((id) => ({ id, name: id }))
  return { models, control, current: control?.currentValue ?? result.models?.currentModelId }
}

function checkMode(result) {
  if (result._meta?.autoMode || result._meta?.yoloMode) throw new Error()
  const modes = [result.currentModeId, result.modes?.currentModeId]
  for (const item of result.configOptions ?? [])
    if (item.id === 'mode' || item.category === 'mode') modes.push(item.currentValue)
  if (
    modes.some(
      (mode) =>
        mode !== undefined &&
        !['default', 'manual', 'agent', 'ask', 'plan', 'normal', 'interactive'].includes(mode),
    )
  )
    throw new Error()
}

// Each prompt has a new process and session, empty cwd, no client
// capabilities, a strict tool policy and no inherited project context.
export async function acpSession(provider, local, cwd, signal, input) {
  signal.throwIfAborted()
  const args = [...local.args]
  if (input) args.unshift('--model', input.model)
  const child = spawn(local.executable, args, { cwd, env: local.env, stdio: ['pipe', 'pipe', 'ignore'] })
  // Stdio closure requests termination. Wait for the CLI to finish writing
  // before deleting the temporary cwd or releasing the profile for reuse.
  const exited = new Promise((resolve) => child.once('close', resolve))
  let sessionId,
    denied = false,
    text = ''
  const rpc = stdio(child, 20000, update, () => {
    denied = true
    rpc.cancel(sessionId)
    return { outcome: 'cancelled' }
  })
  function cancel() {
    if (sessionId) rpc.cancel(sessionId)
    rpc.close()
  }
  function update(params, prompting) {
    if (!sessionId || params?.sessionId !== sessionId) return
    const delta = params.update
    checkMode(delta)
    if (['tool_call', 'tool_call_update'].includes(delta.sessionUpdate)) return cancel()
    if (!prompting) return
    if (delta.sessionUpdate === 'config_option_update') {
      const { control } = catalog(delta)
      if (control && control.currentValue !== input.model) return cancel()
    }
    if (delta.sessionUpdate !== 'agent_message_chunk') return
    const chunk = delta.content
    if (chunk?.type !== 'text' || typeof chunk.text !== 'string' || text.length + chunk.text.length > 32000)
      return cancel()
    text += chunk.text
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const init = await rpc.request('initialize', {
      protocolVersion: 1,
      clientCapabilities:
        provider === 'copilot' ? { _meta: { 'github.com/copilot': { interactive: false } } } : {},
      clientInfo: { name: 'Relay', version: '0.1.0' },
    })
    const family = provider === 'copilot' ? /^(github[ -])?copilot\b/i : /^(xai[ -])?grok\b/i
    // Grok Build 2.0.31 identifies itself through its OAuth method and
    // vendor capabilities instead of the optional ACP agentInfo field.
    const nativeGrok =
      provider === 'grok' &&
      init.agentInfo === undefined &&
      init.authMethods?.some((method) => method.id === 'grok.com' && method.name === 'Grok Build') &&
      record(init.agentCapabilities?._meta?.['x.ai/capabilities'])
    const named = [init.agentInfo?.name, init.agentInfo?.title].some(
      (name) => typeof name === 'string' && family.test(name),
    )
    if (init.protocolVersion !== 1 || !record(init.agentCapabilities) || !(named || nativeGrok))
      throw new Error()
    const result = await rpc.request('session/new', {
      cwd,
      mcpServers: [],
      ...(provider === 'grok' && { _meta: { yoloMode: false, autoMode: false } }),
    })
    sessionId = result.sessionId
    if (!identifier(sessionId) || rpc.closed) throw new Error()
    checkMode(result)
    const { models, current, control } = catalog(result)
    if (!input) return models
    if (!models.some((item) => item.id === input.model)) throw new Error()
    if (current !== input.model) {
      if (!control || !identifier(control.id)) throw new Error()
      const selected = await rpc.request('session/set_config_option', {
        sessionId,
        configId: control.id,
        value: input.model,
      })
      checkMode(selected)
      if (catalog(selected).control?.currentValue !== input.model) throw new Error()
    }
    input.confirm()
    const response = await rpc.request(
      'session/prompt',
      {
        sessionId,
        prompt: [{ type: 'text', text: input.prompt }],
      },
      300000,
    )
    if (
      denied ||
      response.stopReason !== 'end_turn' ||
      !text.trim() ||
      !text.isWellFormed() ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Bidi_Control}]/u.test(text) ||
      privateText(text)
    )
      throw new Error()
    return text
  } finally {
    signal.removeEventListener('abort', cancel)
    rpc.close()
    await exited
  }
}
