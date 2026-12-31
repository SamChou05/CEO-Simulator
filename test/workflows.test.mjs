import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../server/store.mjs'
import { workflowService } from '../server/workflows.mjs'
import { workflowPayload } from '../server/workflow-induction.mjs'
import { startTrace, traceService } from '../server/traces.mjs'
import { tracedAssistant } from '../server/assistant-traces.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const sample = (when, where) => ({
  request: 'Summarize weekly inventory stock changes for ' + when,
  result: 'Inventory stock changes include shortages in the ' + where + ' warehouse.',
})
const first = sample('August', 'north'),
  second = sample('September', 'south')
const workflow = {
  title: 'Compare inventory',
  steps: ['Summarize stock changes.'],
  inputs: ['Weekly inventory'],
  preferences: [],
  checks: ['Check shortages.'],
}
function fixture(t, { induce, path = ':memory:' } = {}) {
  let now = 1000000
  const store = new Store(path)
  const { db } = store
  let closed = false
  const close = () => {
    if (!closed) store.close()
    closed = true
  }
  t.after(close)
  const clock = () => now
  const trace = traceService(db, { clock })
  const calls = []
  const service = workflowService(
    db,
    {},
    {
      clock,
      induce:
        induce ??
        (async (_, signal, { account, examples, beforeSend, onDispatch }) => {
          beforeSend()
          onDispatch('gpt-6.3-astra')
          calls.push({ account, payload: workflowPayload(examples) })
          return workflow
        }),
    },
  )
  const request = (action, change = {}, space = 'today') => service.request({ space, action, ...change })
  const inspect = (space) => request('inspect', {}, space)
  const change = async (action, body = {}, space) =>
    request(action, { ...body, expected: (await inspect(space)).revision }, space)
  const traces = (space = 'today') => trace.request({ space, action: 'inspect' })
  const record = (enabled, days = 7, space = 'today') =>
    trace.request({ space, action: 'settings', expected: traces(space).revision, days, enabled })
  const enable = async (space) => {
    record(true, 7, space)
    await change('settings', { enabled: true }, space)
  }
  const begin = (options = {}, space = 'today') =>
    startTrace(db, space, { provider: 'codex', operation: 'chat', coverage: 'events', ...options })
  const add = (example, options, space) => {
    const run = begin(options, space)
    run.end('succeeded', { example })
    return run.id
  }
  const prepare = async (ids) => change('preview', { ids })
  const analyze = (ticket) => request('analyze', { ticket, account: 'work' })
  return {
    db,
    trace,
    traces,
    record,
    request,
    change,
    inspect,
    enable,
    begin,
    add,
    prepare,
    analyze,
    close,
    calls,
    advance: (ms) => (now += ms),
  }
}
test('metadata remains independent. Capture checks both ends of the run and never reads old work', async (t) => {
  const f = fixture(t)
  await assert.rejects(f.change('settings', { enabled: true }))
  f.record(true)
  const old = f.begin()
  await f.change('settings', { enabled: true })
  old.end('succeeded', { example: first })
  const stale = f.begin()
  await f.change('settings', { enabled: false })
  await f.change('settings', { enabled: true })
  stale.end('succeeded', { example: first })
  f.add(first, { operation: 'subagent' })
  f.add(first, { operation: 'read', provider: 'mcp' })
  f.begin().end('failed', { example: first })
  f.add({ ...first, request: 'x'.repeat(601) + ' password: never-store' })
  f.add({ ...first, result: 'Private contact x@private.com' })
  f.add({ ...first, result: 'Bearer 1234567890abcdef' })
  assert.equal((await f.inspect()).examples.length, 0)
  f.add({ ...first, result: 'a'.repeat(598) + '😅more' })
  const [example] = (await f.inspect()).examples
  assert.ok(example.result.isWellFormed() && example.result.length <= 600)
  assert.doesNotMatch(JSON.stringify(f.traces()), /August|never-store|inventory/)
  f.record(false)
  f.record(true)
  assert.equal((await f.inspect()).enabled, false)
  f.add(second)
  assert.equal((await f.inspect()).examples.length, 1)
  await f.change('forget', { id: '*' })
  assert.equal((await f.inspect()).examples.length, 0)
  assert.ok(f.traces().runs.length)
})
test('local grouping crosses providers but not projects. Send only the preview once. Correction invalidates dependent workflows after restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-wf-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'store.sqlite')
  const f = fixture(t, { path })
  await f.enable()
  const a = f.add(first, { provider: 'claude', project: 'original' })
  const b = f.add(second, { provider: 'gemini', project: 'original' })
  const c = f.add(sample('July', 'other'), { project: 'another' })
  const state = await f.inspect()
  assert.equal(state.groups.length, 1)
  assert.deepEqual(new Set(state.groups[0].ids), new Set([a, b]))
  await assert.rejects(f.prepare([a, c]))
  await assert.rejects(f.prepare([a, a]))
  const { payload, ticket } = await f.prepare([b, a])
  assert.equal(f.calls.length, 0)
  assert.doesNotMatch(JSON.stringify(payload), /another|original|claude|gemini|July/)
  assert.equal(payload.examples[0].request, second.request)
  await assert.rejects(f.request('analyze', { account: 'work', ticket }, 'operations'))
  const { draft } = await f.analyze(ticket)
  assert.deepEqual(f.calls, [{ account: 'work', payload }])
  await assert.rejects(f.analyze(ticket))
  await assert.rejects(f.change('save', { draft, workflow }))
  assert.equal((await f.inspect()).saved.length, 0)
  await f.change('save', { draft })
  f.close()
  const again = fixture(t, { path })
  assert.deepEqual((await again.inspect()).saved[0].workflow, workflow)
  await again.change('correct', { id: a, correction: 'Show shortages first.' })
  assert.equal((await again.inspect()).saved.length, 0)
  await assert.rejects(again.change('correct', { id: b, correction: 'token=never-store' }))
  const review = await again.prepare([a, b])
  assert.equal(review.payload.examples[0].correction, 'Show shortages first.')
  await again.change('forget', { id: a })
  await assert.rejects(again.analyze(review.ticket))
  assert.equal(again.calls.length, 0)
})
test('source revisions distinguish repeated requests, pending changes require approval, undo and trace deletion invalidate evidence', async (t) => {
  const f = fixture(t)
  await f.enable()
  async function run(revision, where) {
    const body = { prompt: first.request, panes: [{ tab: 'stock', revision, text: 'PRIVATE_DOCUMENT' }] }
    const { traceId } = await tracedAssistant(
      f.db,
      'panes',
      async (body, signal, dispatch) => {
        dispatch('gpt-5.2')
        return { commands: [], edits: [{ after: 'PRIVATE_DRAFT' }], answer: sample('', where).result }
      },
      body,
      undefined,
      'today',
      'same',
    )
    return traceId
  }
  const review = (id, outcome) =>
    f.trace.request({
      space: 'today',
      action: 'review',
      id,
      outcome,
      revision: 9,
      count: outcome === 'applied' ? 1 : 0,
    })
  const id = await run(1, 'east')
  assert.equal((await f.inspect()).examples.length, 0)
  review(id, 'applied')
  const retry = await run(1, 'west')
  review(retry, 'applied')
  await assert.rejects(f.prepare([id, retry]))
  const fresh = await run(2, 'north')
  review(fresh, 'applied')
  const state = await f.inspect()
  assert.equal(state.groups.length, 1)
  assert.doesNotMatch(JSON.stringify(state), /PRIVATE_|sourceSet/)
  const { ticket } = await f.prepare([id, fresh])
  const { draft } = await f.analyze(ticket)
  await f.change('save', { draft })
  review(fresh, 'undone')
  assert.equal((await f.inspect()).saved.length, 0)
  assert.equal((await f.inspect()).examples.length, 2)
  f.trace.request({ space: 'today', action: 'forget', id: '*', expected: f.traces().revision })
  assert.deepEqual((await f.inspect()).examples, [])
})
test('pause, correction and expiry before or after handoff cannot be bypassed with a cached preview', async (t) => {
  const waiting = Promise.withResolvers(),
    release = Promise.withResolvers()
  const f = fixture(t, {
    induce: async (_, signal, { beforeSend }) => {
      waiting.resolve()
      await release.promise
      beforeSend()
      return workflow
    },
  })
  await f.enable()
  const ids = [f.add(first), f.add(second)]
  const prior = await f.prepare(ids)
  f.advance(301000)
  await assert.rejects(f.analyze(prior.ticket))
  const { ticket } = await f.prepare(ids)
  const sent = f.analyze(ticket)
  await waiting.promise
  await f.change('settings', { enabled: false })
  await f.change('settings', { enabled: true })
  release.resolve()
  await assert.rejects(sent, /changed/)
  const pending = f.analyze((await f.prepare(ids)).ticket)
  f.record(false)
  await assert.rejects(pending, /changed/)
  f.advance(8 * 86400000)
  f.record(true, 90)
  assert.equal((await f.inspect()).examples.length, 0)
})
test('forgetting an example after dispatch discards the pending model response', async (t) => {
  const sent = Promise.withResolvers()
  const release = Promise.withResolvers()
  const f = fixture(t, {
    induce: async (_, signal, { beforeSend, onDispatch }) => {
      beforeSend()
      onDispatch('codex')
      sent.resolve()
      await release.promise
      return workflow
    },
  })
  await f.enable()
  const ids = [f.add(first), f.add(second)]
  const pending = f.analyze((await f.prepare(ids)).ticket)
  await sent.promise
  await f.change('forget', { id: ids[0] })
  release.resolve()
  await assert.rejects(pending, /changed/)
  assert.deepEqual((await f.inspect()).saved, [])
  assert.equal(f.traces().runs.find((row) => row.operation === 'workflow').status, 'failed')
})
test('workflow API is local and refuses direct example insertion or forged provider payloads', async (t) => {
  const app = relayServer('workflow-access', { built: false })
  t.after(() => app.cleanup())
  const url = await app.start()
  const post = (body, headers = { Origin: url }) =>
    fetch(url + '/api/desks/workflows', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ space: 'today', ...body }),
    })
  for (const headers of [
    {},
    { Origin: url, 'X-Forwarded-For': 'external' },
    { Origin: 'https://example.org' },
  ])
    assert.equal((await post({ action: 'inspect' }, headers)).status, 403)
  assert.equal((await post({ action: 'insert', example: first })).status, 400)
  assert.equal(
    (await post({ action: 'analyze', ticket: 'fake', account: 'default', payload: first })).status,
    400,
  )
  const r = await post({ action: 'inspect' })
  assert.equal(r.headers.get('cache-control'), 'no-store')
  assert.deepEqual((await r.json()).result.examples, [])
})
