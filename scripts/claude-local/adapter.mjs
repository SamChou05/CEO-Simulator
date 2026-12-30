// Adapted from T3 Code's ClaudeProvider and ClaudeAdapter. See NOTICE.md.
import { randomUUID } from 'node:crypto'
import { inEmptyDirectory } from '../../server/providers/antigravity/profiles.mjs'
import { claudeProfiles, personalClaudeProfile } from '../../server/providers/claude/interactive.mjs'
import { isClaudeModel, resultStream } from '../../server/providers/claude/stream.mjs'

function modelsFrom(init) {
  const models = new Map()
  for (const { value, resolvedModel } of init.models ?? []) {
    // Prefer the exact model behind a CLI alias. Keep old CLI aliases when
    // the client does not expose their resolution. Never offer "default".
    const id = isClaudeModel(resolvedModel) ? resolvedModel : value
    if (isClaudeModel(id) || ['sonnet', 'opus', 'haiku'].includes(id)) models.set(id, { id, name: id })
  }
  return [...models.values()].slice(0, 64)
}

// An empty input stream lets us inspect this process's identity and model list
// before disclosing any task text. Each call owns one non-persistent session.
async function session(local, cwd, controller, request) {
  const { query } = await import('@anthropic-ai/claude-agent-sdk')
  controller.signal.throwIfAborted()
  const sessionId = randomUUID()
  const input = Promise.withResolvers()
  async function* messages() {
    const content = await input.promise
    if (content)
      yield {
        type: 'user',
        session_id: sessionId,
        parent_tool_use_id: null,
        message: { role: 'user', content },
      }
  }
  const runtime = query({
    prompt: messages(),
    options: {
      pathToClaudeCodeExecutable: local.executable,
      abortController: controller,
      cwd,
      sessionId,
      persistSession: false,
      ...(request && { model: request.model }),
      env: {
        ...local.env,
        ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
        CLAUDE_CODE_AUTO_CONNECT_IDE: '0',
        CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL: '1',
      },
      settingSources: [],
      settings: { disableAllHooks: true },
      extraArgs: { 'safe-mode': null, 'disable-slash-commands': null, 'no-chrome': null },
      maxTurns: 1,
      permissionMode: 'default',
      tools: [],
      allowedTools: [],
      disallowedTools: ['mcp__*'],
      mcpServers: {},
      strictMcpConfig: true,
      canUseTool: async () => {
        controller.abort()
        return { behavior: 'deny', message: 'Text only.' }
      },
      stderr: () => {},
    },
  })
  const timer = setTimeout(() => controller.abort(), request ? 120000 : 15000)
  try {
    const init = await runtime.initializationResult()
    controller.signal.throwIfAborted()
    if (!local.matches(init.account)) throw new Error('Claude account changed.')
    const models = modelsFrom(init)
    if (!request) return models
    if (!models.some(({ id }) => id === request.model)) throw new Error('Model unavailable.')
    request.confirm()
    input.resolve(request.prompt)
    const stream = resultStream(sessionId, cwd)
    for await (const event of runtime) {
      controller.signal.throwIfAborted()
      if (event.type === 'system' && event.subtype === 'init') {
        if (event.apiKeySource && event.apiKeySource !== 'none') throw new Error('Unexpected credential.')
        if (isClaudeModel(request.model) && event.model !== request.model)
          throw new Error('Unexpected model.')
      }
      stream.push(Buffer.from(JSON.stringify(event) + '\n'))
      if (event.type === 'result') return stream.finish().text
    }
    throw new Error('Missing answer.')
  } finally {
    clearTimeout(timer)
    input.resolve()
    runtime.close()
  }
}

export function personalClaude(names) {
  if (
    names &&
    (!names.length ||
      names.length > 16 ||
      new Set(names).size !== names.length ||
      names.some((name) => !/^[a-z][a-z0-9_-]{0,31}$/.test(name) || name.startsWith('sk-')))
  )
    throw new Error('Provide distinct Claude profile labels, for example npm run start:claude -- personal.')
  const create = (name) => ({
    name,
    id: 'local-claude:' + name,
    models: [],
    state: 'Checking',
  })
  const rows = (names ?? []).map(create)
  const active = new Map()
  let closed = false

  function invalidate(row) {
    row.probe = undefined
    row.models = []
    row.state = 'Check profile, CLI and subscription'
    row.review = undefined
    row.generation = randomUUID()
  }

  function revoke(row) {
    invalidate(row)
    for (const [controller, owner] of active) if (owner === row) controller.abort()
  }

  async function execute(row, projects, request) {
    const controller = new AbortController()
    active.set(controller, row)
    if (request) request.job.cancel = () => controller.abort()
    try {
      const local = await personalClaudeProfile(row.name)
      if (request && local.review !== row.review) throw new Error('Sign-in changed.')
      const result = await inEmptyDirectory(projects, (cwd) => {
        controller.signal.throwIfAborted()
        if (closed) throw new Error('Closing.')
        return session(local, cwd, controller, request)
      })
      controller.signal.throwIfAborted()
      return { result, review: local.review }
    } finally {
      active.delete(controller)
    }
  }

  // A late probe cannot restore approvals after sign-out or an account switch.
  async function discover(row, projects, expectedReview) {
    const probe = Symbol()
    row.probe = probe
    try {
      const { result, review } = await execute(row, projects)
      if (row.probe !== probe || closed) return false
      if (expectedReview && expectedReview !== review) {
        revoke(row)
        return false
      }
      if (row.review !== review || JSON.stringify(row.models) !== JSON.stringify(result))
        row.generation = randomUUID()
      row.review = review
      row.models = result
      row.state = result.length ? 'Ready' : 'No models'
      return !!result.length
    } catch {
      if (row.probe === probe) revoke(row)
      return false
    }
  }

  return {
    rows,
    async update(projects, name, status) {
      if (closed || (names && !names.includes(name))) return
      let row = rows.find((entry) => entry.name === name)
      if (status.status !== 'signed-in' || !status.review || !status.plan || status.plan === 'free') {
        if (row && status.status !== 'exists') revoke(row)
        return false
      }
      if (!row) {
        row = create(name)
        rows.push(row)
      } else if (row.review === status.review && row.state === 'Ready') return true
      else revoke(row)
      return discover(row, projects, status.review)
    },
    async refresh(projects) {
      if (!names) {
        const list = await claudeProfiles({ action: 'list' })
        for (const name of list.names ?? [])
          if (!rows.some((row) => row.name === name)) rows.push(create(name))
      }
      await Promise.all(rows.map((row) => discover(row, projects)))
    },
    async answer(row, projects, request) {
      const generation = row.generation
      try {
        return (await execute(row, projects, request)).result
      } catch (error) {
        if (row.generation === generation) invalidate(row)
        throw error
      }
    },
    close() {
      closed = true
      for (const controller of active.keys()) controller.abort()
    },
  }
}
