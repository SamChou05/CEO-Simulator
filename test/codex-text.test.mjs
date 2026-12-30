import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, readdirSync } from 'node:fs'
import test from 'node:test'
import { codexText } from '../server/providers/codex-text.mjs'

const route = { provider: 'codex', accountId: 'studio', model: 'chosen', key: 'reviewed' }

function setup({ change, respond } = {}) {
  const client = new EventEmitter()
  client.accountOf = (id) => (id === 'handle' ? 'studio' : 'default')
  const sent = Promise.withResolvers()
  const calls = []
  const events = (method, params) =>
    client.emit('event', { method, params: { threadId: 'handle', turnId: 'turn', ...params } })
  const target = {
    id: 'studio',
    provider: 'codex',
    accountDefault: 'other',
    models: [{ id: 'chosen', defaultEffort: 'medium', efforts: ['medium', 'high'] }],
    async rpc(method, params) {
      calls.push({ method, params })
      if (method === 'thread/start') {
        const started = {
          cwd: params.cwd,
          modelProvider: 'openai',
          model: params.model,
          thread: { id: 'handle', cwd: params.cwd, ephemeral: true },
          sandbox: { type: 'readOnly', networkAccess: false },
          approvalPolicy: 'never',
        }
        change?.(started, target)
        return started
      }
      if (method === 'turn/start') {
        sent.resolve()
        if (respond) respond(events, client)
        else {
          events('item/completed', {
            item: { type: 'agentMessage', text: 'secret other response' },
            threadId: 'different',
          })
          events('item/completed', { item: { type: 'agentMessage', text: 'done' } })
          events('turn/completed', { turn: { id: 'turn', status: 'completed' } })
        }
        return { turn: { id: 'turn' } }
      }
    },
  }
  const workspace = {
    projects: [{ cwd: '/repository', workers: [] }],
    client,
    transport: () => target,
    connectionFor: () => 17,
    connected: () => true,
  }
  const job = {}
  const run = (patch = {}, before = () => calls.push({ method: 'confirm' })) =>
    codexText(workspace, { ...route, ...patch }, 'Only this.', job, before)
  return { run, calls, client, target, job, sent: sent.promise, workspace }
}

test('an approved Codex text helper sees only the brief on the exact model and account', async () => {
  const { run, calls, client, job } = setup()
  assert.equal(await run(), 'done')
  assert.deepEqual(
    calls.map((c) => c.method),
    ['thread/start', 'confirm', 'turn/start', 'thread/unsubscribe'],
  )
  const thread = calls[0].params
  assert.equal(thread.ephemeral, true)
  assert.equal(thread.model, 'chosen')
  assert.equal(thread.allowProviderModelFallback, false)
  assert.equal(thread.approvalPolicy, 'never')
  assert.equal(thread.sandbox, 'read-only')
  assert.deepEqual(thread.dynamicTools, [])
  assert.deepEqual(thread.runtimeWorkspaceRoots, [])
  assert.equal(thread.config['features.shell_tool'], false)
  assert.equal(thread.config['features.plugins'], false)
  assert.equal(thread.config.web_search, 'disabled')
  assert.ok(!existsSync(thread.cwd))
  const turn = calls[2].params
  assert.equal(turn.model, 'chosen')
  assert.equal(turn.effort, 'medium')
  assert.deepEqual(JSON.parse(turn.input[0].text), { brief: 'Only this.' })
  assert.equal(job.cancel, undefined)
  assert.deepEqual(client.eventNames(), [])
})

test('provider, login, model, checkout, permission and late approval mismatches prevent sending', async () => {
  for (const change of [
    (r) => {
      r.model = 'fallback'
    },
    (r) => {
      r.modelProvider = 'elsewhere'
    },
    (r) => {
      r.thread.id = 'wrong'
    },
    (r) => {
      r.thread.cwd = '/repository'
    },
    (r) => {
      r.thread.ephemeral = false
    },
    (r) => {
      r.runtimeWorkspaceRoots = ['/repository']
    },
    (r) => {
      r.instructionSources = ['AGENTS.md']
    },
    (r) => {
      r.sandbox.networkAccess = true
    },
    (r) => {
      r.reasoningEffort = 'high'
    },
    (_, target) => {
      target.models = []
    },
  ]) {
    const { run, calls } = setup({ change })
    await assert.rejects(run())
    assert.deepEqual(
      calls.filter((c) => c.method === 'turn/start'),
      [],
    )
  }
  const { run, calls } = setup()
  for (const patch of [{ provider: 'gemini' }, { accountId: 'wrong' }, { model: 'other' }, { effort: 'low' }])
    await assert.rejects(run(patch))
  assert.deepEqual(calls, [])
  await assert.rejects(
    run({}, () => {
      throw new Error('Expired')
    }),
    /Expired/,
  )
  assert.deepEqual(
    calls.map((c) => c.method),
    ['thread/start', 'thread/unsubscribe'],
  )
})

test('cancellation interrupts the same isolated turn, removes listeners, and cleans up the empty folder', async () => {
  const { run, calls, job, sent, client } = setup({ respond: () => {} })
  const pending = assert.rejects(run({ effort: 'high' }))
  await sent
  assert.deepEqual(readdirSync(calls[0].params.cwd), [])
  assert.equal(calls[2].params.effort, 'high')
  job.cancel()
  await pending
  assert.deepEqual(calls.at(-2), { method: 'turn/interrupt', params: { threadId: 'handle', turnId: 'turn' } })
  assert.equal(calls.at(-1).method, 'thread/unsubscribe')
  assert.ok(!existsSync(calls[0].params.cwd))
  assert.deepEqual(client.eventNames(), [])
})

test('reject tool use, approvals, provider reroutes and incomplete replies even during turn startup', async () => {
  for (const respond of [
    (emit) => emit('model/rerouted', {}),
    (emit) => emit('rawResponseItem/completed', { item: { type: 'function_call' } }),
    (emit) => emit('item/started', { item: { type: 'commandExecution' } }),
    (_, client) => client.emit('request', { params: { threadId: 'handle' } }),
    (emit) =>
      emit('turn/completed', {
        turn: { id: 'turn', status: 'failed', items: [{ type: 'agentMessage', text: 'partial' }] },
      }),
    (emit) =>
      emit('turn/completed', {
        turn: {
          id: 'turn',
          status: 'completed',
          items: [{ type: 'fileChange' }, { type: 'agentMessage', text: 'unexpected' }],
        },
      }),
  ]) {
    const { run, client } = setup({ respond })
    await assert.rejects(run())
    assert.deepEqual(client.eventNames(), [])
  }
})

test('the read-only deadline interrupts an unanswered helper without retrying', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { run, calls, sent, client } = setup({ respond: () => {} })
  const pending = assert.rejects(run())
  await sent
  t.mock.timers.tick(300000)
  await pending
  assert.deepEqual(
    calls.map((c) => c.method),
    ['thread/start', 'confirm', 'turn/start', 'turn/interrupt', 'thread/unsubscribe'],
  )
  assert.deepEqual(client.eventNames(), [])
})

test('an account generation change invalidates a still pending response', async () => {
  const { run, calls, sent, client, workspace } = setup({ respond: () => {} })
  const pending = assert.rejects(run())
  await sent
  workspace.connectionFor = () => 18
  client.emit('offline')
  await pending
  assert.deepEqual(
    calls.map((c) => c.method),
    ['thread/start', 'confirm', 'turn/start'],
  )
  assert.deepEqual(client.eventNames(), [])
})
