import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import test from 'node:test'
import { createRecordFields } from '../server/component-api-spec.mjs'
import { phoneListener } from '../server/phone/index.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const route = '/api/desks/memory'
const json = { 'Content-Type': 'application/json' }

async function fixture(t) {
  const relay = relayServer('memory-api', { built: false })
  t.after(() => relay.cleanup())
  const url = await relay.start()
  async function post(body, path = route, status = 200) {
    const res = await fetch(url + path, {
      method: 'POST',
      headers: { ...json, Origin: url },
      body: JSON.stringify(body),
    })
    const response = await res.json()
    assert.equal(res.status, status, response.error)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    if (path === route) assert.deepEqual(Object.keys(response), [status === 200 ? 'result' : 'error'])
    return response.result
  }
  const inspect = (space) => post({ space, action: 'inspect' })
  const settings = async (space, contribute = true, read = true) =>
    post({ space, action: 'settings', contribute, read, expected: (await inspect(space)).revision })
  return { relay, url, post, inspect, settings }
}

test('memory is a desktop-only local JSON POST, with no access through the phone listener', async (t) => {
  const { url, post } = await fixture(t)
  const body = { space: 'today', action: 'status' }
  assert.deepEqual(await post(body), { contribute: false, read: false })
  const address = url + route
  assert.equal((await fetch(address)).status, 404)
  for (const headers of [
    json,
    { ...json, Origin: 'https://example.com' },
    { ...json, Origin: url, Forwarded: 'by=proxy' },
  ]) {
    const res = await fetch(address, { method: 'POST', headers, body: JSON.stringify(body) })
    assert.equal(res.status, 403)
  }
  const malformed = await fetch(address, {
    method: 'POST',
    headers: { ...json, Origin: url },
    body: 'private-example',
  })
  assert.equal(malformed.status, 400)
  assert.doesNotMatch(await malformed.text(), /private-example/)
  await post({ ...body, query: 'z'.repeat(33000) }, route, 413)
  const phone = phoneListener({})
  t.after(() => phone.close())
  phone.server.listen(0, '127.0.0.1')
  await once(phone.server, 'listening')
  const origin = 'http://127.0.0.1:' + phone.server.address().port
  const response = await fetch(origin + route, {
    method: 'POST',
    headers: { ...json, Origin: origin },
    body: JSON.stringify(body),
  })
  assert.equal(response.status, 404)
})

test('explicit guidance is local until separately shared and can be corrected or revoked after restart', async (t) => {
  const { relay, url, post, inspect, settings } = await fixture(t)
  const space = 'content'
  const input = { space, action: 'learn', text: 'For Maple, list blockers before progress.' }
  const recall = () => post({ space: 'coding', action: 'recall', query: 'blockers' })
  await post(input, route, 409)
  await settings(space, true, false)
  await settings('coding', false, true)
  for (const text of ['', 'password: sample-only', 'x'.repeat(1001)])
    await post({ ...input, text }, route, 400)
  const snapshot = await post(input)
  assert.deepEqual(await post(input), snapshot)
  const [item] = snapshot.items
  assert.equal(item.kind, 'preference')
  assert.equal(item.text, input.text)
  assert.deepEqual(await recall(), { items: [] })
  const target = { space, id: item.id, expected: item.revision }
  await post({ ...target, action: 'share', text: input.text }, route, 400)
  const text = 'Show blockers first.'
  const shared = await post({ ...target, action: 'share', text })
  await relay.stop()
  assert.equal(await relay.start(), url)
  const [copy] = (await recall()).items
  assert.deepEqual(copy.sources, [])
  assert.equal(copy.space, 'coding')
  assert.equal(copy.text, text)
  assert.doesNotMatch(JSON.stringify(await relay.state()), /Maple|Show blockers/)
  await post({ ...target, action: 'edit', text: 'New wording' }, route, 409)
  const current = shared.items.find((row) => row.id === item.id)
  await post({ ...target, expected: current.revision, action: 'edit', text: 'Show risks first.' })
  assert.deepEqual(await recall(), { items: [] })
  assert.equal((await inspect(space)).items.length, 1)
})

test('desktop completions accept only opaque sources and allowed steps, with replay protection', async (t) => {
  const { post, inspect, settings } = await fixture(t)
  const space = 'today'
  const source = { space, kind: 'today', id: randomUUID(), revision: 1 }
  const completion = {
    space,
    action: 'completed',
    source,
    sequence: ['collect', 'draft', 'save'],
    corrections: ['owners'],
  }
  assert.deepEqual(await post(completion), { recorded: false })
  await settings(space)
  for (const change of [
    { source: { ...source, space: 'coding' } },
    { source: { ...source, kind: 'routine' } },
    { source: { ...source, id: 'private-example' } },
    { source: { ...source, title: 'private-example' } },
    { corrections: ['private-example'] },
    { sequence: ['private-example'] },
    { text: 'private-example' },
  ])
    await post({ ...completion, ...change }, route, 400)
  assert.deepEqual((await inspect(space)).items, [])
  assert.deepEqual(await post(completion), { recorded: true })
  assert.deepEqual(await post(completion), { recorded: false })
  await post({ ...completion, source: { ...source, id: randomUUID() } })
  const snapshot = await inspect(space)
  assert.deepEqual(snapshot.items.filter((item) => item.kind === 'event').length, 2)
  assert.match(snapshot.items.find((item) => item.kind === 'procedure').text, /missing owners/)
  await post({ space, action: 'clear', expected: snapshot.revision })
  assert.deepEqual(await post(completion), { recorded: false })
  assert.deepEqual((await inspect(space)).items, [])
})

test('fresh desk and approved component writes contribute only workflow metadata', async (t) => {
  const { post, inspect, settings } = await fixture(t)
  const space = 'content'
  const input = {
    title: 'Private example',
    label: 'Maple',
    body: 'Unpublished meeting notes.',
    stage: 'draft',
    date: '',
  }
  const item = { ...input, id: randomUUID(), revision: 0, archived: false }
  const write = { space, requestId: randomUUID(), item }
  await post(write, '/api/desks')
  await settings(space)
  await post(write, '/api/desks')
  await post({ ...write, requestId: randomUUID() }, '/api/desks', 409)
  assert.deepEqual((await inspect(space)).items, [])
  await post({ ...write, requestId: randomUUID(), item: { ...item, revision: 1 } }, '/api/desks')
  const api = {
    id: 'create',
    description: 'Create a reviewed draft',
    resources: ['createRecord'],
    files: [],
    inputs: createRecordFields.map((name) => ({ name, type: 'string' })),
    source: 'function handle() { return {data:{ok:true}} }',
    tests: [{ input: JSON.stringify(input), expect: '{"ok":true}' }],
  }
  const call = {
    space,
    component: 'drafts',
    api,
    operation: { kind: 'api', id: api.id, input },
    key: randomUUID(),
  }
  await post(call, '/api/component-api')
  await post(call, '/api/component-api')
  const { items } = await inspect(space)
  assert.equal(items.length, 2)
  assert.ok(items.some((row) => row.sources[0].id === item.id && row.sources[0].revision === 2))
  assert.doesNotMatch(JSON.stringify(items), /Private example|Maple|meeting notes/)
})

test('routine corrections require both opt-ins, never copy raw details and disappear with the source', async (t) => {
  const { post, inspect, settings } = await fixture(t)
  const space = 'custom-' + randomUUID()
  const routine = (body) => post({ space, ...body }, '/api/desks/routines')
  const automate = (body) => post({ space, ...body }, '/api/desks/automations')
  await routine({
    action: 'create',
    routine: { name: 'Maple', instructions: 'Summarize.', fields: ['Client'] },
  })
  const save = (id) =>
    routine({
      action: 'save',
      entry: { id, title: 'Private title', inputs: ['Maple'], output: 'Private output' },
    })
  await settings(space)
  await save(randomUUID())
  await settings(space, false)
  await automate({ action: 'learning', enabled: true })
  const previous = randomUUID()
  await save(previous)
  await settings(space)
  await save(previous)
  assert.deepEqual((await inspect(space)).items, [])
  const id = randomUUID()
  await save(id)
  await save(id)
  await automate({ action: 'correct', id, expected: '', correction: 'Use three bullets in the summary.' })
  const snapshot = await inspect(space)
  assert.equal(snapshot.items.length, 2)
  const preference = snapshot.items.find((row) => row.kind === 'preference')
  assert.equal(preference.text, 'Use three bullets in the summary.')
  assert.doesNotMatch(JSON.stringify(snapshot), /Maple|Private/)
  await automate({
    action: 'correct',
    id,
    expected: preference.text,
    correction: 'Confidential results for Maple.',
  })
  const next = await inspect(space)
  assert.equal(next.items.length, 1)
  assert.doesNotMatch(JSON.stringify(next), /Maple|Confidential|bullets/)
  await save(randomUUID())
  assert.ok((await inspect(space)).items.some((item) => item.kind === 'procedure'))
  await routine({ action: 'remove', id })
  assert.equal((await inspect(space)).items.length, 1)
  await settings(space, false)
  await automate({ action: 'forget', id: '*' })
  assert.deepEqual((await inspect(space)).items, [])
})
