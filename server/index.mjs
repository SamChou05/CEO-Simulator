import { inspectDeskCopies } from './desk-portability.mjs'
import { listSpaces, createSpace } from './desk-spaces.mjs'
import { deskRecovery } from './component-api-store.mjs'
import { routineHistoryRevisions, routineStore } from './routine-store.mjs'
import { automations } from './automations.mjs'
import { routineAssistant } from './routine-assistant.mjs'
import { paneAssistant } from './pane-assistant.mjs'
import { integrationService } from './integrations/service.mjs'
import { traceService, startTrace } from './traces.mjs'
import { workflowService } from './workflows.mjs'
import { tracedAssistant } from './assistant-traces.mjs'
import { memoryService } from './memory.mjs'
import { memoryCapture } from './memory-capture.mjs'
import { linkedAssistant } from './linked-assistant.mjs'
import { deskAssistant } from './desk-assistant.mjs'
import { readDesks, writeDesk, deskRevision } from './desk-store.mjs'
import { componentApi, testComponentApi } from './component-api.mjs'
import { componentAction, componentOrigin } from './component-actions.mjs'
import { workspaceDesigner, InvalidDesignOutput } from './workspace-design.mjs'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Store } from './store.mjs'
import { Codex } from './codex.mjs'
import { codexOnboarding } from './accounts/onboarding.mjs'
import { geminiOnboarding } from './providers/antigravity/onboarding.mjs'
import { providerConnections } from './providers/connections.mjs'
import { configuredGemini } from './providers/antigravity/profiles.mjs'
import { configuredAntigravity } from './providers/antigravity/review.mjs'
import { claudeProfiles } from './providers/claude/interactive.mjs'
import { configuredClaudeAccounts } from './providers/claude/config.mjs'
import { Coordinator } from './coordinator.mjs'
import { automaticLeadModels } from './providers/subagents.mjs'
import { createEventStream, snapshotCursor } from './events.mjs'
import { mountTerminals } from './terminal/socket.mjs'
import { startPhone } from './phone/index.mjs'

const port = Number(process.env.PORT || 4321)
// The account holder's optional SDK installation is local to the source checkout.
const personalNames =
  process.argv[2] === '--personal-claude'
    ? process.argv.slice(3)
    : process.env.RELAY_PERSONAL_CLAUDE?.split(',')
delete process.env.RELAY_PERSONAL_CLAUDE
const hasSDK = existsSync(
  new URL(
    '../scripts/claude-local/node_modules/@anthropic-ai/claude-agent-sdk/package.json',
    import.meta.url,
  ),
)
const personal =
  hasSDK && personalNames?.[0] !== ''
    ? (await import('../scripts/claude-local/adapter.mjs')).personalClaude(personalNames)
    : undefined
const phonePort = process.env.RELAY_PHONE_PORT
const phoneTailscale = process.env.RELAY_PHONE_TAILSCALE
delete process.env.RELAY_PHONE_PORT
delete process.env.RELAY_PHONE_TAILSCALE
const codexProfiles = codexOnboarding()
const accounts = codexProfiles.accounts
const antigravity = configuredAntigravity(process.env.RELAY_ANTIGRAVITY, accounts)
delete process.env.RELAY_ANTIGRAVITY
const reserved = antigravity
  ? [...accounts, { home: antigravity.home, name: antigravity.accountId }]
  : accounts
const gemini = configuredGemini(reserved)
const addGoogle = geminiOnboarding([])
delete process.env.RELAY_GEMINI_ACCOUNTS
const textAccounts = configuredClaudeAccounts([
  ...reserved,
  ...gemini.map(({ home, accountId }) => ({ home, name: accountId })),
])
const otherHomes = [
  ...(antigravity ? [{ home: antigravity.home, name: antigravity.accountId }] : []),
  ...JSON.parse(process.env.RELAY_CLAUDE_ACCOUNTS ?? '[]').flatMap(({ name, home, workspace }) =>
    [home, workspace].map((path) => ({ name: name.trim(), home: path })),
  ),
]
// This is startup configuration for Relay alone. Don't pass the list of
// private home paths to Git, package scripts or any other child process.
delete process.env.RELAY_CODEX_ACCOUNTS
delete process.env.RELAY_CLAUDE_ACCOUNTS
async function createClient() {
  if (!codexProfiles.enabled && !accounts.length && !textAccounts.length) return new Codex()
  const { CodexPool } = await import('./accounts/pool.mjs')
  return new CodexPool([
    { id: 'default', name: 'Default', client: new Codex({ pinDefault: !codexProfiles.enabled }) },
    ...accounts.map(({ id, name, home }) => ({
      id,
      name,
      client: new Codex({ home, subscriptionOnly: codexProfiles.enabled }),
    })),
    ...textAccounts,
  ])
}
const codex = await createClient()
let workspace, store, vite
const cursor = snapshotCursor()
const leadDefaults = process.env.RELAY_DB ? [] : automaticLeadModels()
// Desktop clients receive workspace names and a revision for refreshing
// their separate desk data. Neither document bodies nor notes enter this snapshot.
function workspaceList() {
  const spaces = listSpaces(store.db)
  const routines = routineHistoryRevisions(store.db)
  return spaces.map((space) =>
    routines.has(space.id) ? { ...space, routine: true, historyRevision: routines.get(space.id) } : space,
  )
}
const desktopSnapshot = () => ({
  ...workspace.snapshot(),
  ...(leadDefaults.length && { automaticLeadModels: leadDefaults }),
  deskRevision: deskRevision(store.db),
  customSpaces: workspaceList(),
})
const events = createEventStream(desktopSnapshot, cursor)

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}
async function api(req, res, path) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method === 'GET') {
    if (path === '/api/terminal-count') return json(res, 200, { active: terminals.count() })
    if (path === '/api/cwd') return json(res, 200, { cwd: process.cwd() })
    if (path === '/api/desks') return json(res, 200, readDesks(store.db))
    if (path === '/api/state') {
      res.setHeader('X-Relay-Snapshot', cursor())
      return json(res, 200, desktopSnapshot())
    }
    if (path === '/api/events') return events.subscribe(res)
  }
  const providers = path === '/api/provider-profiles'
  const claude = path === '/api/claude-profiles'
  const workflowRoute = path === '/api/desks/workflows'
  const traceRoute = path === '/api/desks/traces'
  const memoryRoute = path === '/api/desks/memory'
  const integrationRoute = path === '/api/desks/integrations'
  const desks =
    integrationRoute ||
    workflowRoute ||
    traceRoute ||
    memoryRoute ||
    path === '/api/desks' ||
    path === '/api/desks/spaces' ||
    path === '/api/desks/portability' ||
    path === '/api/desks/recovery' ||
    path === '/api/desks/routines' ||
    path === '/api/desks/automations' ||
    path === '/api/desks/routine-assist' ||
    path === '/api/desks/pane-assist' ||
    path === '/api/desks/linked-assist' ||
    path === '/api/desks/assist'
  const designing = path === '/api/workspace-design'
  const generated = path === '/api/component-api' || path === '/api/component-api/test'
  const component = path === '/api/component-action' || path === '/api/component-origin'
  if (
    (path === '/api/action' || providers || claude || designing || generated || component || desks) &&
    req.method === 'POST'
  ) {
    if (
      (workflowRoute || traceRoute || memoryRoute || integrationRoute) &&
      (req.headers.origin !== 'http://' + req.headers.host ||
        req.headersDistinct.host.length !== 1 ||
        Object.keys(req.headers).some((name) => /^(?:forwarded$|x-forwarded-|tailscale-)/.test(name)))
    )
      return json(res, 403, {
        error:
          traceRoute || workflowRoute
            ? 'Use Run traces in the local Relay workspace.'
            : integrationRoute
              ? 'Use Integrations in the local Relay workspace.'
              : 'Use Memory in the local Relay workspace.',
      })
    if (req.headers['content-type']?.split(';')[0] !== 'application/json')
      return json(res, 415, { error: 'Expected JSON' })
    const chunks = []
    let length = 0
    for await (const chunk of req) {
      length += chunk.length
      if (integrationRoute && length > 32 * 1024)
        return json(res, 413, { error: 'Integration request too large.' })
      if (workflowRoute && length > 4096) return json(res, 413, { error: 'Workflow request too large.' })
      if (traceRoute && length > 2048) return json(res, 413, { error: 'Trace request too large.' })
      if (memoryRoute && length > 32 * 1024) return json(res, 413, { error: 'Memory request too large.' })
      if ((claude || providers) && length > 1024)
        return json(res, 413, { error: 'Profile request too large.' })
      if (desks && length > 448 * 1024) return json(res, 413, { error: 'Workspace request too large.' })
      if (generated && length > 256 * 1024) return json(res, 413, { error: 'API definition too large.' })
      if (component && length > 48 * 1024) return json(res, 413, { error: 'Component request too large.' })
      if (designing && length > 1600 * 1024) return json(res, 413, { error: 'Design request too large.' })
      if (length > 2 * 1024 * 1024) return json(res, 413, { error: 'The request exceeds 2 MB.' })
      chunks.push(chunk)
    }
    let body
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch (error) {
      if (integrationRoute) return json(res, 400, { error: 'Check the integration request.' })
      if (workflowRoute) return json(res, 400, { error: 'Check the workflow request.' })
      if (traceRoute) return json(res, 400, { error: 'Check the trace request.' })
      if (memoryRoute) return json(res, 400, { error: 'Check the memory request.' })
      throw error
    }
    if (integrationRoute) {
      const controller = new AbortController()
      res.once('close', () => {
        if (!res.writableEnded) controller.abort()
      })
      try {
        return json(res, 200, { result: await integrations.request(body, controller.signal) })
      } catch (error) {
        return json(res, error.status || 500, {
          error: error.status ? error.message : 'Integrations unavailable.',
        })
      }
    }
    if (workflowRoute) {
      const controller = new AbortController()
      res.once('close', () => {
        if (!res.writableEnded) controller.abort()
      })
      try {
        return json(res, 200, { result: await workflows.request(body, controller.signal) })
      } catch (error) {
        if ([400, 409].includes(error.status)) return json(res, error.status, { error: error.message })
        return json(res, 500, { error: 'Workflow learning is unavailable. Refresh and try again.' })
      }
    }
    if (traceRoute) {
      try {
        return json(res, 200, { result: traces.request(body) })
      } catch (error) {
        if ([400, 409].includes(error.status)) return json(res, error.status, { error: error.message })
        return json(res, 500, { error: 'Run traces unavailable. Refresh and try again.' })
      }
    }
    if (memoryRoute) {
      try {
        return json(res, 200, { result: memory.request(body) })
      } catch (error) {
        if (error.status === 409 || error.status === 400)
          return json(res, error.status, { error: error.message })
        return json(res, 500, { error: 'Memory unavailable. Refresh before trying again.' })
      }
    }
    if (providers) {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      return json(res, 200, await subscriptions(body, controller.signal))
    }
    if (claude) {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      const result = await claudeProfiles(body, controller.signal)
      if (personal && ['add', 'login', 'check'].includes(body?.action) && result.status !== 'invalid') {
        result.helpers = await personal.update(workspace.projects, body.name, result)
        events.publish()
      }
      return json(res, 200, result)
    }
    if (path === '/api/desks/portability') return json(res, 200, inspectDeskCopies(store.db, body))
    if (path === '/api/desks/spaces') {
      const result = createSpace(store.db, body)
      events.publish()
      return json(res, 200, { result })
    }
    if (path === '/api/desks') {
      try {
        const previous = deskRevision(store.db)
        const result = writeDesk(store.db, body)
        capture.desk(body.space, previous, body.requestId)
        events.publish()
        return json(res, 200, { result })
      } catch (error) {
        if (error.status === 409 || error.status === 400)
          return json(res, error.status, { error: error.message })
        return json(res, 500, { error: 'Workspace storage unavailable. Retry your save.' })
      }
    }
    if (path === '/api/desks/recovery') {
      try {
        return json(res, 200, { result: deskRecovery(store.db, body) })
      } catch (error) {
        if (error.status === 409 || error.status === 400)
          return json(res, error.status, { error: error.message })
        return json(res, 500, { error: 'App data unavailable. Try again.' })
      }
    }
    if (path === '/api/desks/automations') {
      try {
        const result = automatic.request(body)
        capture.automation(body, result.learning)
        if (body.action === 'correct' && body.expected !== body.correction) {
          const trace = startTrace(store.db, body.space, {
            provider: 'relay',
            operation: 'correction',
            coverage: 'events',
          })
          trace.event('change.corrected', { item: body.id })
          trace.end('succeeded')
        }
        return json(res, 200, { result })
      } catch (error) {
        if ([400, 404, 409].includes(error.status)) return json(res, error.status, { error: error.message })
        return json(res, 500, { error: 'Automations unavailable. Check run history before retrying.' })
      }
    }
    if (path === '/api/desks/routines') {
      try {
        const previous =
          body?.action === 'save' ? routineHistoryRevisions(store.db).get(body.space) : undefined
        const result = routineStore(store.db, body)
        if (['create', 'revise', 'restore', 'save', 'remove'].includes(body.action)) events.publish()
        const historyRevision = routineHistoryRevisions(store.db).get(body.space)
        if (body.action === 'save' && historyRevision !== previous) capture.routine(body.space, result)
        if (body.action === 'remove') capture.forget(body.space, body.id)
        const suggested =
          body.action === 'inspect'
            ? automatic.hint(body.space, result)
            : body.action === 'save' || body.action === 'remove'
              ? automatic.hint(body.space)
              : undefined
        return json(res, 200, { result, suggested, historyRevision })
      } catch (error) {
        if (error.status === 409 || error.status === 400)
          return json(res, error.status, { error: error.message })
        return json(res, 500, { error: 'Routine storage unavailable. Try again.' })
      }
    }
    if (path === '/api/desks/routine-assist') {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      try {
        return json(
          res,
          200,
          await tracedAssistant(
            store.db,
            body?.mode === 'chat' ? 'chat' : body?.mode === 'rewrite' ? 'rewrite' : 'routine',
            askRoutine,
            body,
            controller.signal,
            body?.space ?? req.headers['x-relay-workspace'],
            req.headers['x-relay-project'],
          ),
        )
      } catch (error) {
        if (error.status === 409) return json(res, 409, { error: error.message })
        throw error
      }
    }
    if (path === '/api/desks/pane-assist') {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      return json(
        res,
        200,
        await tracedAssistant(
          store.db,
          'panes',
          askPanes,
          body,
          controller.signal,
          req.headers['x-relay-workspace'],
          req.headers['x-relay-project'],
        ),
      )
    }
    if (path === '/api/desks/linked-assist') {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      return json(
        res,
        200,
        await tracedAssistant(
          store.db,
          'linked',
          askLinked,
          body,
          controller.signal,
          'today',
          req.headers['x-relay-project'],
        ),
      )
    }
    if (path === '/api/desks/assist') {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      return json(
        res,
        200,
        await tracedAssistant(store.db, 'desk', askDesk, body, controller.signal, body?.space),
      )
    }
    if (generated) {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      const prior = body?.space ? deskRevision(store.db) : undefined
      const result =
        path === '/api/component-api/test'
          ? await testComponentApi(body, controller.signal)
          : await componentApi(workspace, body, controller.signal)
      if (prior !== undefined && prior !== deskRevision(store.db)) {
        if (path === '/api/component-api' && body.api.resources.includes('createRecord'))
          capture.desk(body.space, prior, 'component-create:' + body.key)
        events.publish()
      }
      return json(res, 200, { result })
    }
    if (path === '/api/component-origin') {
      if (!body || typeof body.project !== 'string' || Object.keys(body).length !== 1)
        return json(res, 400, { error: 'Expected a project ID.' })
      const repo = await componentOrigin(workspace, body.project)
      return json(res, 200, { repo })
    }
    if (component) {
      const result = await componentAction(workspace, body)
      return json(res, 200, { result })
    }
    if (designing) {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      let design
      try {
        design = (
          await tracedAssistant(
            store.db,
            'design',
            generateDesign,
            body,
            controller.signal,
            body?.space ?? 'coding',
          )
        ).result
      } catch (error) {
        if (error instanceof InvalidDesignOutput)
          return json(res, 422, { error: error.message, repairable: true })
        throw error
      }
      return json(res, 200, body.review === true ? { review: design } : { design })
    }
    const result = await workspace.action(body)
    return json(res, 200, { result: result ?? null })
  }
  return json(res, 404, { error: 'Unknown API route' })
}

const types = {
  html: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  svg: 'image/svg+xml',
  woff2: 'font/woff2',
  png: 'image/png',
  webp: 'image/webp',
}
async function assets(path, res) {
  const file = path === '/' ? '/index.html' : path
  const mime = types[file.split('.').pop()]
  if (!mime || !/^\/(?:assets\/)?[a-zA-Z0-9_\-.]+$/.test(file)) return json(res, 404, { error: 'Not found' })
  try {
    const bytes = await readFile(new URL('../dist' + file, import.meta.url))
    res.writeHead(200, { 'Content-Type': mime })
    res.end(bytes)
  } catch {
    json(res, 404, { error: 'Missing build. Run npm run build first.' })
  }
}

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  const host = req.headers.host
  if (
    !['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
    (req.headers.origin && req.headers.origin !== 'http://' + host) ||
    req.headers['sec-fetch-site'] === 'cross-site'
  )
    return json(res, 403, { error: 'Only local, same-origin requests are accepted.' })
  const path = req.url.split('?')[0]
  try {
    if (path.startsWith('/api/')) await api(req, res, path)
    else if (vite) vite.middlewares(req, res)
    else await assets(path, res)
  } catch (error) {
    json(res, 400, { error: error.message || 'Request failed' })
  }
})
if (process.argv.includes('--dev')) {
  const { createServer: createVite } = await import('vite')
  vite = await createVite({ server: { middlewareMode: true, hmr: { server } } })
}
const mask = process.umask(0o077)
store = new Store(process.env.RELAY_DB || join(homedir(), '.relay', 'workspace.sqlite'))
process.umask(mask)
const traces = traceService(store.db)
setInterval(() => {
  try {
    traces.sweep()
    workflows.prune()
  } catch {
    console.warn('Could not prune run traces.')
  }
}, 3600000).unref()
workspace = new Coordinator(store, codex, events.publish, {
  antigravity,
  subagents: { gemini, claude: textAccounts, personal },
  terminalBusy: (cwd) => terminals.busy(cwd),
})
const workflows = workflowService(store.db, workspace)
const subscriptions = providerConnections({
  db: store.db,
  workspace,
  codex,
  codexProfiles,
  addGoogle,
  reserved: otherHomes,
})
const memory = memoryService(store.db)
const capture = memoryCapture(store.db, memory)
const askDesk = deskAssistant(workspace)
const askRoutine = routineAssistant(workspace, store.db, { memory })
const generateReport = routineAssistant(workspace)
const automatic = automations(
  store.db,
  async (body, signal, space) =>
    (await tracedAssistant(store.db, 'automation', generateReport, body, signal, space)).result,
  (accountId) => workspace.connected({ accountId, provider: 'codex' }),
)
const integrations = integrationService(store.db)
const askPanes = paneAssistant(workspace, { memory, integrations })
const askLinked = linkedAssistant(workspace)
const generateDesign = workspaceDesigner(workspace)
const terminals = mountTerminals(
  server,
  port,
  () => workspace.projects,
  (cwd) => workspace.checks.busy(cwd),
)
let phone
server.listen(port, '127.0.0.1', () => {
  console.log('Relay available at http://127.0.0.1:' + port)
  workspace.ci.start()
  if (gemini.length || personal || workspace.subagents.connectedHelpers.size)
    void workspace.subagents.refresh()
  phone = startPhone(workspace, phonePort, port, phoneTailscale)
  codex
    .connect()
    .catch((err) =>
      console.warn(
        'Codex unavailable:',
        accounts.length ? 'Check the configured Codex clients.' : err.message,
      ),
    )
    .finally(() => automatic.start())
})
async function close() {
  automatic.stop()
  workspace.ci.close()
  phone?.close()
  server.close()
  events.close()
  terminals.close()
  await Promise.all([workspace.checks.close(), workspace.antigravity.close(), workspace.subagents.close()])
  codex.close()
  store.close()
  process.exit(0)
}
process.once('SIGINT', close)
process.once('SIGTERM', close)
