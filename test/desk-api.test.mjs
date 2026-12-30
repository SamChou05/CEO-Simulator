// Production SQLite, Coordinator and QuickJS handlers. No provider turns.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { componentApi, testComponentApi } from '../server/component-api.mjs'
import { apiAllowedIn, validApi } from '../server/component-api-spec.mjs'
import { createSpace } from '../server/desk-spaces.mjs'
import { writeDesk } from '../server/desk-store.mjs'
import { Store, makeProject } from '../server/store.mjs'

const counter = {
  id: 'counter',
  description: 'Add to the local total',
  resources: ['store'],
  files: [],
  inputs: [{ name: 'add', type: 'number' }],
  source:
    'function handle({store,input}) { const total = (store.total ?? 0) + input.add; return {data:{total},store:{total}} }',
  tests: [{ input: '{"add":1}', expect: '{"total":1}' }],
}
const index = {
  id: 'index',
  description: 'Show the latest entries',
  resources: ['records'],
  files: [],
  inputs: [],
  source:
    'function handle({records,truncated}) { return {data:{first:records[0] ?? null, count:records.length, truncated}} }',
  tests: [{ input: '{}', expect: '{"first":null,"count":0,"truncated":false}' }],
}
const request = (space, api, input = {}, key = randomUUID()) => ({
  space,
  component: 'overview',
  api,
  operation: { kind: 'api', id: api.id, input },
  key,
})
function save(db, space, title, extra = {}) {
  const item = {
    id: randomUUID(),
    revision: 0,
    title,
    stage: space === 'operations' ? 'blocked' : 'draft',
    date: '',
    label: '',
    body: 'Confidential description',
    archived: false,
    ...extra,
  }
  return writeDesk(db, { space, requestId: randomUUID(), item })
}

test('workspace API stores and request receipts survive restart without aliasing projects or other spaces', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-desk-api-'))
  const path = join(dir, 'store.sqlite')
  let store = new Store(path)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const project = makeProject('Coding', dir, 'main')
  project.id = 'content'
  store.save(project)
  const custom = createSpace(store.db, { id: 'custom-' + randomUUID(), name: 'Sales' })
  let host = new Coordinator(store, new Codex())
  const call = (req) => componentApi(host, req)
  const scopes = ['content', 'operations', 'today', custom.id]
  const key = randomUUID()
  const first = request('content', counter, { add: 1 }, key)
  const { space, ...withoutSpace } = first
  const coding = {
    ...withoutSpace,
    project: project.id,
    operation: { ...first.operation, input: { add: 10 } },
  }
  assert.deepEqual(await call(coding), { total: 10 })
  await assert.rejects(componentApi(host, first, AbortSignal.abort()))
  assert.deepEqual(await Promise.all([call(first), call(first)]), [{ total: 1 }, { total: 1 }])
  for (const [i, space] of scopes.entries())
    assert.deepEqual(await call(request(space, counter, { add: i + 1 }, key)), { total: i + 1 })
  await assert.rejects(call(request('content', counter, { add: 2 }, key)), /different API call/)
  assert.deepEqual(await call({ ...request('content', counter, { add: 8 }), component: 'other' }), {
    total: 8,
  })
  assert.deepEqual(await call(request('content', { ...counter, id: 'next' }, { add: 9 })), { total: 9 })
  store.save(project, [], true)
  store.close()
  store = new Store(path)
  host = new Coordinator(store, new Codex())
  for (const [i, space] of scopes.entries()) {
    assert.deepEqual(await call(request(space, counter, { add: 10 })), { total: i + 11 })
    assert.deepEqual(await call(request(space, counter, { add: i + 1 }, key)), { total: i + 1 })
  }
  assert.deepEqual(await call(request('content', counter, { add: 0 })), { total: 11 })
})

test('approved workspace index is read-only, bounded, local and excludes archived entries, credentials and bodies', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const host = new Coordinator(store, new Codex())
  const call = (space) => componentApi(host, request(space, index))
  assert.deepEqual(await call('content'), { first: null, count: 0, truncated: false })
  const post = save(store.db, 'content', 'News', { label: 'Blog' })
  save(store.db, 'content', 'Old', { archived: true })
  const task = save(store.db, 'operations', 'Prepare calendar', { date: '2027-01-23' })
  const first = { id: post.id, title: 'News', stage: 'draft', label: 'Blog', date: '' }
  assert.deepEqual(await call('content'), { first, count: 1, truncated: false })
  assert.deepEqual(await call('operations'), {
    first: { id: task.id, title: 'Prepare calendar', stage: 'blocked', label: '', date: '2027-01-23' },
    count: 1,
    truncated: false,
  })
  assert.deepEqual(await testComponentApi({ api: index }), {
    data: { first: null, count: 0, truncated: false },
  })
  save(store.db, 'content', 'password="excluded"')
  assert.deepEqual(await call('content'), { first, count: 1, truncated: true })
  for (let i = 1; i <= 101; i++) save(store.db, 'content', 'Post ' + i)
  const latest = await call('content')
  assert.equal(latest.count, 100)
  assert.equal(latest.truncated, true)
  assert.equal(latest.first.title, 'Post 101')
  const write = { ...index, source: 'function handle() {return {data:{}, store:{bad:true}}}' }
  await assert.rejects(componentApi(host, request('content', write)), /store permission/)
})

test('desk handlers require one real scope and never get implicit records, repository or combined storage permissions', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const host = new Coordinator(store, new Codex())
  const custom = createSpace(store.db, { id: 'custom-' + randomUUID(), name: 'Sales' })
  const call = (body) => componentApi(host, body)
  const stateless = {
    ...index,
    resources: [],
    source:
      'function handle({files,paths,history,store,records}) { return {data:{files,paths,history,store,access:Array.isArray(records)}} }',
  }
  save(store.db, 'operations', 'Private')
  await call(request('operations', counter, { add: 1 }))
  for (const space of ['operations', custom.id])
    assert.deepEqual(await call(request(space, stateless)), {
      files: {},
      paths: [],
      history: [],
      store: {},
      access: false,
    })
  assert.equal(apiAllowedIn(index), false)
  for (const space of ['today', custom.id]) {
    assert.equal(apiAllowedIn(index, space), false)
    await assert.rejects(call(request(space, index)), /Invalid/)
  }
  for (const space of ['coding', 'custom-' + randomUUID(), 'missing', '', null, {}])
    await assert.rejects(call(request(space, stateless)), /Invalid|unavailable/)
  const { space, ...noScope } = request('content', index)
  for (const body of [noScope, { ...noScope, space, project: 'content' }, { ...noScope, project: 'content' }])
    await assert.rejects(call(body), /Invalid/)
  for (const resources of [
    ['records', 'fileIndex'],
    ['store', 'records'],
    ['gitHistory', 'records'],
  ])
    assert.equal(validApi({ ...index, resources }), false)
  assert.equal(validApi({ ...index, files: ['README.md'] }), false)
  for (const extra of [
    { resources: ['gitHistory'] },
    { resources: ['fileIndex'] },
    { files: ['README.md'] },
  ]) {
    const api = { ...stateless, ...extra }
    assert.ok(validApi(api))
    assert.equal(apiAllowedIn(api, 'content'), false)
    await assert.rejects(call(request('content', api)), /Invalid/)
  }
})
