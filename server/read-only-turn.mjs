import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accountPattern, belongsTo } from './accounts/routing.mjs'
import { input } from './codex.mjs'

// The model receives only the supplied payload, in an ephemeral, tool-free
// thread outside every checkout. Keep the same constraints for all callers.
export async function readOnlyTurn(
  workspace,
  signal,
  { baseInstructions, outputSchema, payload, attachments = [], failed, account = 'default' },
) {
  if (typeof account !== 'string' || !accountPattern.test(account))
    throw new Error('Choose a valid Codex account.')
  // Resolve a single Codex profile, even when another provider or a different
  // account is online. The connection generation and thread must agree.
  const owner = { accountId: account, provider: 'codex' }
  const client = workspace.transport(owner)
  const connection = workspace.connectionFor(owner)
  const ready = () => workspace.connected(owner) && connection === workspace.connectionFor(owner)
  if (!ready())
    throw new Error(
      account === 'default'
        ? 'Connect the Default Codex account to continue.'
        : 'Connect the selected Codex account or choose another one.',
    )
  let cwd,
    threadId,
    turnId,
    answer,
    done = false,
    stopped
  const events = workspace.client
  const finished = Promise.withResolvers()
  // The CLI can deliver the final message in the same chunk as turn/start.
  const early = []
  const observe = ({ method, params: q }) => {
    if (done || stopped || !threadId || q?.threadId !== threadId) return
    if (!['item/completed', 'turn/completed', 'thread/closed'].includes(method)) return
    if (!turnId) {
      if (early.length < 32) early.push({ method, params: q })
      else stop()
      return
    }
    if (method === 'thread/closed') return stop()
    if (
      method === 'item/completed' &&
      q.turnId === turnId &&
      q.item?.type === 'agentMessage' &&
      q.item.phase !== 'commentary'
    )
      answer = q.item.text
    if (method === 'turn/completed' && q.turn?.id === turnId) {
      done = true
      finished.resolve(q.turn)
    }
  }
  function stop(error = failed()) {
    stopped ??= error
    finished.resolve(null)
  }
  function cancel() {
    stop(failed('Generation was cancelled.'))
  }
  function check() {
    if (stopped) throw stopped
    if (!ready() || signal?.aborted) throw failed()
  }
  function disconnect() {
    if (!ready()) stop()
  }
  const timer = setTimeout(() => stop(failed('Generation timed out. Try one change at a time.')), 300000)
  signal?.addEventListener('abort', cancel)
  events.on('offline', disconnect)
  events.on('accountChanged', disconnect)
  events.on('event', observe)
  try {
    cwd = await mkdtemp(join(tmpdir(), 'relay-design-'))
    check()
    const started = await client
      .rpc('thread/start', {
        cwd,
        // The user's pinned CLI model may not belong to the signed-in account.
        ...(client.accountDefault ? { model: client.accountDefault } : {}),
        ephemeral: true,
        selectedCapabilityRoots: [],
        dynamicTools: [],
        environments: [],
        sandbox: 'read-only',
        approvalPolicy: 'never',
        baseInstructions,
        config: {
          'features.multi_agent': false,
          'features.goals': false,
          'features.shell_tool': false,
          'features.apps': false,
          'features.plugins': false,
          'features.hooks': false,
          web_search: 'disabled',
          mcp_servers: {},
          project_doc_max_bytes: 0,
        },
      })
      .catch(() => {
        throw failed()
      })
    const handle = started?.thread?.id
    if (!handle || !belongsTo(events, handle, account)) throw failed()
    threadId = handle
    check()
    if (
      !started.thread.ephemeral ||
      started.sandbox?.type !== 'readOnly' ||
      started.sandbox.networkAccess !== false ||
      started.approvalPolicy !== 'never'
    )
      throw failed(
        'Codex did not confirm a temporary read-only thread. Check the CLI version and permissions.',
      )
    // The CLI can have a pinned effort for a different model. Use the
    // selected account's advertised default for interactive design turns.
    const model = client.models?.find((entry) => entry.id === client.accountDefault)
    const effort = model?.efforts?.includes(model.defaultEffort) ? model.defaultEffort : undefined
    const response = await client
      .rpc('turn/start', {
        threadId,
        environments: [],
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
        outputSchema,
        ...(effort && { effort }),
        input: [...input(JSON.stringify(payload)), ...attachments],
      })
      .catch(() => {
        throw failed()
      })
    turnId = response?.turn?.id
    if (!turnId) throw failed()
    for (const packet of early) observe(packet)
    check()
    const turn = await finished.promise
    check()
    return { turn, answer }
  } finally {
    clearTimeout(timer)
    events.off('event', observe)
    events.off('offline', disconnect)
    events.off('accountChanged', disconnect)
    signal?.removeEventListener('abort', cancel)
    if (threadId && ready()) {
      if (turnId && !done) void client.rpc('turn/interrupt', { threadId, turnId }).catch(() => {})
      void client.rpc('thread/unsubscribe', { threadId }).catch(() => {})
    }
    if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => {})
  }
}
