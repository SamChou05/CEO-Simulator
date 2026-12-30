import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { validDesign } from '../server/design-spec.mjs'
import { workspaceDesigner } from '../server/workspace-design.mjs'
import { componentApi, testComponentApi } from '../server/component-api.mjs'
import { apiAllowedIn, validApi } from '../server/component-api-spec.mjs'
import { Store } from '../server/store.mjs'
import { routineStore } from '../server/routine-store.mjs'

const design = {
  name: 'Ocean',
  summary: 'A green header.',
  rules: [
    {
      target: 'header',
      css: 'color:#03e258;background:linear-gradient(20deg,#123,var(--accent));border-radius:999px',
    },
  ],
  panels: [],
}
test('only bounded designs, scoped styling and supported data or actions can render', () => {
  assert.ok(validDesign(design))
  for (const target of ['body', 'settings', 'header, body', '__proto__', ['header']])
    assert.equal(validDesign({ ...design, rules: [{ target, css: 'color:red' }] }), false)
  for (const css of [
    'position:fixed',
    'display:none',
    'color:red!important',
    'color:red}body{color:blue',
    'background:url(https://example.com)',
    'background:URL(test)',
    'background:image-set("file" 1x)',
    'background:u\\72l(abc)',
    'color:var(--secret)',
    'color:rgb(0,0,0',
    'font-family:"broken',
    'font-size:0px',
    'box-shadow:1e9px 0 red',
    'line-height:100000',
    'padding:40px',
  ])
    assert.equal(validDesign({ ...design, rules: [{ target: 'sidebar', css }] }), false, css)
  const panel = {
    location: 'chat',
    css: 'display:grid;grid-template-columns:repeat(2,1fr)',
    items: [{ kind: 'progress', label: 'Tasks', css: '' }],
  }
  assert.ok(validDesign({ ...design, panels: [panel] }))
  for (const change of [
    { location: 'settings' },
    { css: 'grid-column:99999' },
    { items: [{ kind: 'shell', label: 'Do it', css: '' }] },
    { items: [{ ...panel.items[0], onClick: 'code' }] },
  ])
    assert.equal(validDesign({ ...design, panels: [{ ...panel, ...change }] }), false)
  assert.equal(validDesign({ ...design, panels: Array(7).fill(panel) }), false)
  assert.equal(validDesign({ ...design, name: 'Bad\u202e' }), false)
})
function fixture(onTurn, overrides = {}) {
  const client = new EventEmitter()
  const calls = []
  const send = (method, params) => client.emit('event', { method, params: { threadId: 't', ...params } })
  client.rpc = async (method, params) => {
    calls.push({ method, params })
    if (method === 'thread/start')
      return {
        thread: { id: 't', ephemeral: true },
        approvalPolicy: 'never',
        sandbox: { type: 'readOnly', networkAccess: false },
        ...overrides,
      }
    if (method === 'turn/start') {
      onTurn(send)
      return { turn: { id: 'a' } }
    }
  }
  const workspace = { client, transport: () => client, connected: () => true, connectionFor: () => 1 }
  return { client, calls, workspace, generate: workspaceDesigner(workspace) }
}
test('routine dashboard example runs on summaries alone and never sends entries to the designer', async (t) => {
  const { workspace, calls, generate } = fixture((send) => {
    const app = {
      name: 'Board',
      summary: 'A dashboard',
      source: 'function Workspace(){return <div/>}',
      apis: [],
    }
    send('item/completed', { turnId: 'a', item: { type: 'agentMessage', text: JSON.stringify(app) } })
    send('turn/completed', { turn: { id: 'a', status: 'completed' } })
  })
  const store = new Store(':memory:')
  t.after(() => store.close())
  workspace.store = store
  const space = 'custom-' + randomUUID()
  const other = 'custom-' + randomUUID()
  for (const id of [space, other]) {
    routineStore(store.db, {
      action: 'create',
      space: id,
      routine: { name: id, fields: ['Private notes'], instructions: 'Private instructions' },
    })
  }
  const save = (title) =>
    routineStore(store.db, {
      action: 'save',
      space,
      entry: { id: randomUUID(), title, inputs: ['Private input'], output: 'Private output' },
    })
  const { createdAt } = save('Saved report')
  save('token="synthetic-example"')
  await generate({ space, frontend: true, request: 'Show my reports' })
  assert.doesNotMatch(
    JSON.stringify(calls),
    /Saved report|Private notes|Private instructions|Private input|Private output|synthetic-example/,
  )
  const instructions = calls[0].params.baseInstructions
  const api = JSON.parse(instructions.split('\n').find((line) => line.startsWith('{"id":"load-entries"')))
  assert.deepEqual(await testComponentApi({ api }), { data: { entries: [], partial: false } })
  for (const target of [undefined, 'operations', 'content', 'today'])
    assert.equal(apiAllowedIn(api, target), false)
  assert.equal(validApi({ ...api, resources: ['routineEntries', 'store'] }), false)
  const read = (space) =>
    componentApi(workspace, {
      space,
      component: 'dashboard',
      api,
      key: randomUUID(),
      operation: { kind: 'api', id: api.id, input: {} },
    })
  assert.deepEqual(await read(other), { entries: [], partial: false })
  assert.deepEqual(await read(space), {
    entries: [{ title: 'Saved report', createdAt, revision: 1 }],
    partial: true,
  })
})

test('handles events before turn/start resolves and cleans up the ephemeral thread and cwd', async () => {
  const { generate, calls, client } = fixture((send) => {
    send('turn/completed', { turn: { id: 'other', status: 'failed' } })
    send('item/completed', { turnId: 'a', item: { type: 'agentMessage', text: JSON.stringify(design) } })
    send('item/completed', { threadId: 'other', turnId: 'a', item: { type: 'agentMessage', text: 'other' } })
    send('turn/completed', { turn: { id: 'a', status: 'completed' } })
  })
  assert.deepEqual(await generate({ request: 'Ocean' }), design)
  assert.deepEqual(
    calls.map((c) => c.method),
    ['thread/start', 'turn/start', 'thread/unsubscribe'],
  )
  assert.equal(existsSync(calls[0].params.cwd), false)
  assert.equal(calls[0].params.ephemeral, true)
  assert.equal(calls[0].params.approvalPolicy, 'never')
  assert.deepEqual(calls[1].params.sandboxPolicy, { type: 'readOnly', networkAccess: false })
  assert.deepEqual(client.eventNames(), [])
})
test('aborting cancels only the design turn and a connection change prevents using an old result', async () => {
  const started = Promise.withResolvers()
  const { generate, client, calls, workspace } = fixture(() => started.resolve())
  const ctrl = new AbortController()
  const job = generate({ request: 'A' }, ctrl.signal)
  await started.promise
  await assert.rejects(generate({ request: 'B' }), /already/)
  ctrl.abort()
  await assert.rejects(job, /could not generate/)
  assert.deepEqual(
    calls.slice(-2).map((c) => c.method),
    ['turn/interrupt', 'thread/unsubscribe'],
  )
  assert.deepEqual(calls.at(-2).params, { threadId: 't', turnId: 'a' })
  assert.deepEqual(client.eventNames(), [])
  workspace.connected = () => false
  await assert.rejects(generate({ request: 'C' }), /Connect/)
})
test('generation refuses a changed account, writable sandbox, malformed input and untrusted prior data', async () => {
  const bad = fixture(() => assert.fail(), { sandbox: { type: 'workspaceWrite' } })
  await assert.rejects(bad.generate({ request: ' ' }), /prompt/)
  await assert.rejects(bad.generate({ request: 'X', previous: { ...design, unexpected: 'x' } }), /prompt/)
  assert.equal(bad.calls.length, 0)
  await assert.rejects(bad.generate({ request: 'X' }), /could not generate/)
  const changed = fixture((send) => {
    changed.workspace.connectionFor = () => 2
    send('turn/completed', {
      turn: { id: 'a', status: 'completed', items: [{ type: 'agentMessage', text: JSON.stringify(design) }] },
    })
  })
  await assert.rejects(changed.generate({ request: 'X' }), /could not generate/)
  assert.equal(changed.calls.at(-1).method, 'turn/start')
})

const counter = {
  id: 'focus-counter',
  name: 'Focus counter',
  location: 'workspace',
  source: `function render({state, event}) {
    const count = (state.count ?? 0) + (event?.id === 'focus' ? 1 : 0)
    return {state:{count}, view:{type:'button',id:'focus',text:'Focus '+count}}
  }`,
}
const app = { ...design, rules: [], components: [counter] }

test('component-only and mixed designs preserve older layouts and reject ambiguous code or extra data', () => {
  assert.ok(validDesign(design))
  assert.ok(validDesign({ ...design, components: [] }))
  assert.ok(validDesign(app))
  assert.ok(validDesign({ ...design, components: [counter] }))
  for (const components of [null, [], {}, [counter, counter], [null], [counter, undefined]]) {
    assert.equal(validDesign({ ...app, components }), false)
  }
  for (const bad of [
    { name: '' },
    { name: 'x'.repeat(65) },
    { location: 'approval' },
    { state: { count: 2 } },
    { project: {} },
    { source: 123 },
    { source: '   ' },
    { source: 'x'.repeat(18001) },
    { source: 'x\u202e' },
    { source: 'x\u0000' },
    ...['', 'two words', 'x--y', '-x', 'hidden/', '1-', 'X', ['key'], 'x'.repeat(49)].map((id) => ({ id })),
  ]) {
    assert.equal(
      validDesign({ ...app, components: [{ ...counter, ...bad }] }),
      false,
      JSON.stringify(bad).slice(0, 80),
    )
  }
  const four = Array.from({ length: 4 }, (_, i) => ({
    ...counter,
    id: 'clock-' + i,
    source: counter.source.padEnd(18000),
  }))
  assert.ok(validDesign({ ...app, components: four }))
  assert.equal(validDesign({ ...app, components: [...four, counter] }), false)
  assert.equal(
    validDesign({
      ...app,
      components: four.map((row) => ({ ...row, source: '\n'.repeat(17000) + counter.source })),
    }),
    false,
  )
})

test('the designer requests JavaScript source and sends only the request and prior design for refinement', async () => {
  const next = {
    ...app,
    components: Array.from({ length: 4 }, (_, i) => ({
      ...counter,
      id: 'counter-' + i,
      source: counter.source.padEnd(17000),
    })),
  }
  const { generate, calls } = fixture((send) => {
    send('turn/completed', {
      turn: { id: 'a', status: 'completed', items: [{ type: 'agentMessage', text: JSON.stringify(next) }] },
    })
    send('thread/closed', {})
  })
  const request = 'Turn the counter into four counters'
  assert.deepEqual(
    await generate({ request, previous: app, project: { name: 'private' }, state: { count: 2 } }),
    next,
  )
  const { baseInstructions, dynamicTools, environments } = calls[0].params
  assert.match(baseInstructions, /function render\(\{project, state, event, now\}\)/)
  assert.deepEqual(dynamicTools, [])
  assert.deepEqual(environments, [])
  const { input, outputSchema } = calls[1].params
  assert.equal(input.length, 1)
  assert.deepEqual(JSON.parse(input[0].text), { request, previous: app })
  assert.ok(outputSchema.required.includes('components'))
  const component = outputSchema.properties.components.items
  assert.deepEqual(component.required, ['id', 'name', 'location', 'source', 'permissions', 'apis', 'checks'])
  assert.equal(component.additionalProperties, false)
  assert.equal(component.properties.source.type, 'string')
  assert.deepEqual(component.properties.location.enum, ['workspace', 'sidebar', 'chat', 'abovePrompt'])
})

test('design metadata and source stay isolated from runtime state and model failure text', async () => {
  const bad = fixture(() => assert.fail())
  await assert.rejects(
    bad.generate({
      request: 'Adjust',
      previous: { ...app, components: [{ ...counter, state: { secret: 1 } }] },
    }),
    /design prompt/,
  )
  assert.equal(bad.calls.length, 0)
  for (const [text, reason] of [
    ['{"name":"private text"', /response was incomplete/],
    [
      JSON.stringify({ ...app, components: [{ ...counter, source: 'private text'.repeat(1600) }] }),
      /too large/,
    ],
    [JSON.stringify({ ...app, components: [{ ...counter, state: 'private text' }] }), /unsupported design/],
  ]) {
    const { generate, client, calls } = fixture((send) =>
      send('turn/completed', {
        turn: { id: 'a', status: 'completed', items: [{ type: 'agentMessage', text }] },
      }),
    )
    await assert.rejects(
      generate({ request: 'Adjust' }),
      (e) => reason.test(e.message) && !e.message.includes('private text'),
    )
    assert.equal(calls.at(-1).method, 'thread/unsubscribe')
    assert.deepEqual(client.eventNames(), [])
  }
})

test('operation declarations and generated steps are bounded by the guest contract', () => {
  const step = { id: 'read', value: 'true', expect: '', operation: 'readFile' }
  const valid = (permissions, checks) =>
    validDesign({ ...app, components: [{ ...counter, permissions, checks }] })
  assert.ok(valid(['readFile'], [step]))
  assert.equal(valid([], [step]), false)
  assert.equal(valid(['readFile', 'readFile'], []), false)
  assert.equal(valid(['readFile'], Array(9).fill(step)), false)
  assert.equal(valid(['shell'], []), false)
  assert.equal(valid(['readFile'], [{ ...step, extra: 'unexpected' }]), false)
})

test('uses the account-compatible model and refuses external or malformed image attachments', async () => {
  const { client, generate, calls } = fixture((send) =>
    send('turn/completed', {
      turn: { id: 'a', status: 'completed', items: [{ type: 'agentMessage', text: JSON.stringify(design) }] },
    }),
  )
  client.accountDefault = 'advertised'
  for (const layout of ['file:///tmp/work.png', 'https://example.org/x', 'data:image/png;base64,AAAA']) {
    await assert.rejects(generate({ request: 'Ocean', layout }), /layout image/)
  }
  assert.equal(calls.length, 0)
  await generate({ request: 'Ocean' })
  assert.equal(calls[0].params.model, client.accountDefault)
})
