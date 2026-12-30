import assert from 'node:assert/strict'
import test from 'node:test'
import { Store } from '../server/store.mjs'
import { traceService, startTrace } from '../server/traces.mjs'
import { tracedAssistant } from '../server/assistant-traces.mjs'
import { relayServer } from './helpers/relay-server.mjs'
const details = {
  provider: 'codex',
  operation: 'panes',
  coverage: 'events',
  project: 'PRIVATE-project',
  task: 'PRIVATE-task',
  model: 'PRIVATE-model',
}
function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  let now = 1000
  const { db } = store
  const api = traceService(db, { clock: () => now })
  const request = (change, space = 'today') => api.request({ space, ...change })
  const inspect = (space) => request({ action: 'inspect' }, space)
  const settings = (enabled, space, days = 30) =>
    request({ action: 'settings', enabled, days, expected: inspect(space).revision }, space)
  const begin = (space = 'today', data = details) => startTrace(db, space, data)
  return {
    db,
    request,
    inspect,
    settings,
    begin,
    advance: (days) => {
      now += days * 86400000
    },
  }
}
test('opt in per workspace across providers, opaque identifiers, disable, forget and late events', (t) => {
  const { db, request, inspect, settings, begin } = fixture(t)
  assert.equal(begin().id, undefined)
  settings(true)
  assert.equal(begin('coding').id, undefined)
  assert.equal(begin('today', { ...details, provider: 'PRIVATE-user-controlled' }).id, undefined)
  const first = begin()
  first.event('tool.started', { tool: 'PRIVATE-tool', item: 'PRIVATE-name', secret: 'PRIVATE' })
  first.event('PRIVATE-kind')
  first.end('succeeded', { tokens: 38, SECRET: 'PRIVATE' })
  first.end('failed')
  const newer = begin('today', { ...details, provider: 'claude', parent: first.id })
  settings(true, 'coding')
  begin('coding', { ...details, parent: first.id }).end('failed')
  const [other] = inspect('coding').runs
  assert.equal(other.parent, undefined)
  const [child, prior] = inspect().runs
  assert.equal(child.parent, prior.id)
  assert.equal(child.project, prior.project)
  assert.notEqual(other.project, prior.project)
  assert.equal(prior.tokens, 38)
  assert.equal(prior.status, 'succeeded')
  assert.equal(prior.events.length, 1)
  for (const table of ['trace_runs', 'trace_events'])
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM ' + table).all()), /PRIVATE/)
  assert.throws(() =>
    request({ action: 'forget', id: first.id, expected: inspect('coding').revision }, 'coding'),
  )
  settings(false)
  settings(true)
  newer.event('tool.succeeded')
  newer.end('succeeded')
  assert.equal(inspect().runs[0].status, 'interrupted')
  assert.deepEqual(inspect().runs[0].events, [])
  const running = begin()
  request({ action: 'forget', id: '*', expected: inspect().revision })
  running.event('change.applied')
  running.end('succeeded')
  assert.deepEqual(inspect().runs, [])
  assert.equal(db.prepare('SELECT count(*) AS n FROM trace_events').get().n, 0)
  assert.equal(inspect('coding').runs.length, 1)
})
test('retention and cap are workspace local and an earlier deletion cannot erase unseen work', (t) => {
  const { settings, inspect, request, advance, begin } = fixture(t)
  settings(true, 'today', 7)
  settings(true, 'coding')
  begin('coding').end('failed')
  const revision = inspect().revision
  for (let i = 0; i < 105; i++) begin().end('succeeded')
  assert.equal(inspect().runs.length, 100)
  assert.throws(() => request({ action: 'forget', expected: revision, id: '*' }), { status: 409 })
  advance(8)
  assert.equal(inspect().runs.length, 0)
  assert.equal(inspect('coding').runs.length, 1)
})
test('review evidence belongs to a specific validated proposal and consent period', async (t) => {
  const { db, request, settings, inspect } = fixture(t)
  settings(true)
  const pane = { tab: 'private-tab', text: 'PRIVATE', revision: 7 }
  const ask = async (body, signal, dispatch) => {
    dispatch('gpt-6.3-astra')
    return { commands: [], edits: [{}, {}] }
  }
  const run = () => tracedAssistant(db, 'panes', ask, { panes: [pane] }, undefined, 'today')
  const { traceId } = await run()
  const review = (outcome, count, revision = 9, id = traceId, space) =>
    request({ action: 'review', id, outcome, count, revision }, space).recorded
  assert.equal(review('applied', 3), false)
  assert.equal(review('applied', 1, 9, traceId, 'coding'), false)
  assert.equal(review('applied', 1), true)
  assert.equal(review('applied', 1), false)
  assert.equal(review('undone', 0, 10), false)
  assert.equal(review('undone', 0), true)
  assert.equal(review('undone', 0), false)
  assert.deepEqual(
    inspect().runs[0].events.map((e) => e.kind),
    [
      'request.sent',
      'source.selected',
      'result.received',
      'change.proposed',
      'change.applied',
      'change.undone',
    ],
  )
  const late = await run()
  settings(false)
  settings(true)
  assert.equal(review('applied', 1, 10, late.traceId), false)
  await assert.rejects(
    tracedAssistant(
      db,
      'chat',
      async (_, signal, dispatch) => {
        dispatch()
        throw Error('PRIVATE')
      },
      {},
      undefined,
      'today',
    ),
  )
  assert.equal(inspect().runs[0].status, 'failed')
  assert.doesNotMatch(JSON.stringify(inspect()), /private/i)
})
test('trace API is local-only, bounded and exposes no generic event ingestion', async (t) => {
  const app = relayServer('trace-access', { built: false })
  t.after(() => app.cleanup())
  const url = await app.start()
  const endpoint = url + '/api/desks/traces'
  const post = (body, headers = { Origin: url }) =>
    fetch(endpoint, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ space: 'coding', ...body }),
    })
  for (const headers of [{}, { Origin: url, 'x-forwarded-host': 'other' }, { Origin: 'https://example.org' }])
    assert.equal((await post({ action: 'inspect' }, headers)).status, 403)
  assert.equal((await post({ action: 'record', text: 'PRIVATE' })).status, 400)
  assert.equal(
    (await post({ action: 'settings', expected: 0, enabled: true, days: 90, prompt: 'PRIVATE' })).status,
    400,
  )
  assert.equal((await post({ action: 'inspect', data: 'x'.repeat(2048) })).status, 413)
  const response = await post({ action: 'inspect' })
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual((await response.json()).result, {
    space: 'coding',
    enabled: false,
    days: 30,
    revision: 0,
    runs: [],
  })
})
