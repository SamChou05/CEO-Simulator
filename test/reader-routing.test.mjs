import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { requestDigest } from '../server/request-digest.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { githubAction } from '../server/github/index.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const worker = { name: 'Reviewer', role: 'Review the API' }

function fixture(t, demo = false) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const p = makeProject('Routing', '/fixture', 'main')
  p.paused = true
  p.demo = demo
  p.workers = [{ id: 'api', name: 'API', codex: 'existing', chat: [] }]
  store.save(p)
  const c = new Coordinator(store, new EventEmitter())
  const act = (type, key, fields = {}) => c.action({ type, key, project: p.id, ...fields })
  return { c, act, store, project: p.id, saved: () => store.load()[0] }
}

test('an in-flight thread list cannot swallow an assignment sharing its transport key', async (t) => {
  const { c, act, saved } = fixture(t)
  const page = Promise.withResolvers()
  c.client.rpc = (method, args) => {
    assert.equal(method, 'thread/list')
    assert.equal(args.cwd, '/fixture')
    return page.promise
  }
  const key = id()
  const listed = act('listThreads', key)
  const assign = () => act('task', key, { worker: 'api', title: 'Update the API' })
  const writes = Promise.all([assign(), assign()])
  page.resolve({
    data: [
      { id: 'existing', cwd: '/fixture' },
      { id: 'other', cwd: '/unrelated' },
      { id: 'available', cwd: '/fixture', preview: 'Private preview' },
    ],
  })
  const available = [{ id: 'available', name: '', preview: 'Private preview' }]
  assert.deepEqual(await listed, available)
  assert.deepEqual(await writes, [key, key])
  assert.equal(await assign(), key)
  assert.deepEqual(await act('listThreads', key), available)
  assert.deepEqual(
    saved().tasks.map((task) => task.id),
    [key],
  )
  const actionRequest = requestDigest({
    type: 'task',
    key,
    project: saved().id,
    worker: 'api',
    title: 'Update the API',
  })
  assert.deepEqual(saved().calls, { ['action:' + key]: { result: key, actionRequest } })
})

test('history reads the event log after restart instead of replaying a cached worker ID', async (t) => {
  const { act, store, project, saved } = fixture(t)
  const key = id()
  assert.equal(await act('worker', key, worker), key)
  const reopened = new Coordinator(store, new EventEmitter())
  const history = await reopened.action({ type: 'history', project, key })
  assert.deepEqual(history, store.history(saved()))
  assert.equal(history[0].ref, key)
  const receipt = saved().calls['action:' + key]
  assert.match(receipt.profileRequest, /^[0-9a-f]{64}$/)
  assert.deepEqual(saved().calls, {
    ['action:' + key]: { result: key, profileRequest: receipt.profileRequest },
  })
})

test('concurrent changes and diff reads remain distinct and retain checkout validation', async (t) => {
  const { act, saved } = fixture(t, true)
  const key = id()
  const { files } = await act('changes', id())
  const path = files[0].path
  const [changes, patch] = await Promise.all([
    act('changes', key, { worker: 'api' }),
    act('diff', key, { path }),
  ])
  assert.deepEqual(changes.files, files)
  assert.ok(patch.diff?.includes('diff --git a/' + path))
  assert.deepEqual(saved().calls, {})
  await act('worker', key, worker)
  await assert.rejects(act('changes', key, { worker: 'unknown' }), /Thread not found/)
  await assert.rejects(act('diff', key, { path, target: 'main' }), /local repository/)
  assert.deepEqual(await act('diff', key, { path }), patch)
})

test('concurrent fork retries coalesce and history bypasses the in-flight worker mutation', async (t) => {
  const { c, act, saved } = fixture(t)
  const result = Promise.withResolvers()
  const methods = []
  c.client.rpc = (method) => {
    methods.push(method)
    return method === 'thread/fork' ? result.promise : {}
  }
  const key = id()
  const fork = () => act('worker', key, { ...worker, fork: 'api' })
  const retries = Promise.all([fork(), fork(), fork()])
  const history = act('history', key)
  result.resolve({ thread: { id: 'forked' } })
  assert.deepEqual(await retries, [key, key, key])
  assert.equal(await fork(), key)
  assert.deepEqual(methods, ['thread/fork', 'thread/name/set'])
  assert.deepEqual(
    saved().workers.map((w) => w.codex),
    ['existing', 'forked'],
  )
  assert.deepEqual(await history, [])
})

test('GitHub list and detail bypass cached mutations and never persist private responses', async (t) => {
  const { c, act, saved } = fixture(t)
  const key = id()
  await act('worker', key, worker)
  const repo = 'example/relay'
  const issue = { number: 1, title: 'Private issue', state: 'OPEN', updatedAt: '2026-01-01T00:00:00Z' }
  const repository = {
    nameWithOwner: repo,
    issues: { nodes: [issue] },
    pullRequests: { nodes: [] },
    issue: { ...issue, body: 'Private body' },
  }
  // Exercise the registered handlers, replacing only their executable runner.
  async function run(file, args) {
    if (file === 'git')
      return { stdout: args.includes('rev-parse') ? '/fixture' : 'https://github.com/' + repo }
    assert.equal(file, 'gh')
    return { stdout: JSON.stringify({ data: { repository } }) }
  }
  for (const type of ['githubList', 'githubDetail']) {
    const read = c.readers.get(type)
    assert.equal(read, githubAction)
    c.readers.set(type, (p, a) => read(p, a, run))
  }
  const [list, detail] = await Promise.all([
    act('githubList', key),
    act('githubDetail', key, { repo, kind: 'issue', number: 1 }),
  ])
  assert.equal(list.items[0].title, issue.title)
  assert.equal(detail.item.body, repository.issue.body)
  assert.doesNotMatch(JSON.stringify(saved()), /Private issue|Private body/)
  const receipt = saved().calls['action:' + key]
  assert.match(receipt.profileRequest, /^[0-9a-f]{64}$/)
  assert.deepEqual(saved().calls, {
    ['action:' + key]: { result: key, profileRequest: receipt.profileRequest },
  })
})

const historyWith = (text) => [
  { id: 'turn', startedAt: 1, items: [{ id: 'reply', type: 'agentMessage', text }] },
]

test('sync still coalesces concurrent chat updates and permits a later refresh', async (t) => {
  const { c, act, saved } = fixture(t)
  const key = id()
  let count = 0
  c.client.history = async () => historyWith('Version ' + ++count)
  const refresh = () => act('sync', key, { id: 'api' })
  await Promise.all([refresh(), refresh()])
  assert.equal(saved().workers[0].chat[0].text, 'Version 1')
  await refresh()
  assert.equal(saved().workers[0].chat[0].text, 'Version 2')
  assert.deepEqual(saved().calls, {})
})

test('a pending chat refresh neither swallows a task nor replays its saved ID on later refreshes', async (t) => {
  const { c, act, saved } = fixture(t)
  const key = id()
  const gate = Promise.withResolvers()
  let reads = 0
  c.client.history = async () => {
    const version = ++reads
    await gate.promise
    return historyWith('Version ' + version)
  }
  const refresh = () => act('sync', key, { id: 'api' })
  const assign = () => act('task', key, { worker: 'api', title: 'Verify response' })
  const concurrent = Promise.all([refresh(), assign(), refresh(), assign()])
  gate.resolve()
  assert.deepEqual(await concurrent, [undefined, key, undefined, key])
  assert.equal(saved().workers[0].chat[0].text, 'Version 1')
  assert.equal(await refresh(), undefined)
  assert.equal(saved().workers[0].chat[0].text, 'Version 2')
  assert.equal(await assign(), key)
  assert.deepEqual(
    saved().tasks.map((task) => task.id),
    [key],
  )
  const actionRequest = requestDigest({
    type: 'task',
    key,
    project: saved().id,
    worker: 'api',
    title: 'Verify response',
  })
  assert.deepEqual(saved().calls, { ['action:' + key]: { result: key, actionRequest } })
})

test('refreshes during a task request coalesce only for the same worker and key', async (t) => {
  const { c, act, saved } = fixture(t)
  c.projects[0].workers.push({ id: 'qa', name: 'QA', codex: 'tester', chat: [] })
  const key = id()
  const reads = []
  c.client.history = async (thread) => {
    reads.push(thread)
    return historyWith('Read ' + thread)
  }
  const refresh = (id) => act('sync', key, { id })
  const write = act('task', key, { worker: 'api', title: 'Implement response' })
  await Promise.all([write, refresh('api'), refresh('qa'), refresh('api'), refresh('qa')])
  assert.deepEqual(reads, ['existing', 'tester'])
  assert.deepEqual(
    saved().workers.map((w) => w.chat[0].text),
    ['Read existing', 'Read tester'],
  )
  const actionRequest = requestDigest({
    type: 'task',
    key,
    project: saved().id,
    worker: 'api',
    title: 'Implement response',
  })
  assert.deepEqual(saved().calls, { ['action:' + key]: { result: key, actionRequest } })
})
