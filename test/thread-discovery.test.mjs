import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const cwd = '/work/project'
const threadId = 'outside'
const candidate = { id: threadId, name: 'Review', cwd, preview: 'Inspect the API' }
const prompt = (text) => ({ type: 'userMessage', content: [{ type: 'text', text }] })
const answer = (text) => ({ type: 'agentMessage', phase: 'final_answer', text })
const files = (...paths) => ({
  type: 'fileChange',
  status: 'completed',
  changes: paths.map((path) => ({ path, diff: 'PRIVATE patch' })),
})
const turn = (id, items = [], status = 'completed') => ({ id, items, status, itemsView: 'full' })
const unavailable = /^Error: Could not preview this Codex thread\. Refresh the thread list and try again\.$/

function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = makeProject('Project', cwd, 'main')
  store.save(project)
  const calls = []
  const responses = {
    'thread/list': () => ({ data: [candidate] }),
    'thread/read': () => ({ thread: { id: threadId, cwd, status: { type: 'active' } } }),
    'thread/turns/list': () => ({ data: [turn('latest', [answer('PRIVATE result')])] }),
  }
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, args) => {
    calls.push([method, args])
    return responses[method](args)
  }
  let changes = 0
  const c = new Coordinator(store, client, () => changes++)
  const [p] = c.projects
  const act = (type, fields) => c.action({ project: p.id, key: id(), type, ...fields })
  const preview = (args) => act('previewThread', { threadId, ...args })
  const list = () => act('listThreads')
  store.db.exec('PRAGMA query_only = ON')
  return { p, c, client, calls, responses, preview, list, changes: () => changes }
}

test('discovery returns bounded plain text and millisecond updates for unclaimed threads in this checkout', async (t) => {
  const { p, c, calls, responses, list } = fixture(t)
  const other = makeProject('Other', '/other', 'main')
  other.workers.push({ id: 'worker', codex: 'claimed', archived: true })
  c.projects.push(other)
  const before = structuredClone(c.projects)
  responses['thread/list'] = ({ cursor }) =>
    cursor
      ? {
          data: [
            { ...candidate, name: 'Duplicate' },
            {
              cwd,
              id: 'long',
              name: 'n'.repeat(190),
              preview: 'x'.repeat(319) + '🧭',
              updatedAt: Number.MAX_SAFE_INTEGER,
            },
            { cwd, id: 'empty', name: [], preview: { text: 'PRIVATE' }, updatedAt: '1' },
          ],
        }
      : {
          data: [
            null,
            {},
            { ...candidate, id: '' },
            { ...candidate, id: 'bad\nid' },
            { ...candidate, id: 4 },
            { ...candidate, id: 'claimed' },
            { ...candidate, id: 'child', cwd: cwd + '/app' },
            { ...candidate, id: 'peer', cwd: '/work/other' },
            {
              ...candidate,
              updatedAt: 1730012345,
              name: ' \u202eReview\nAPI ',
              preview: 'Visible\0 preview',
            },
          ],
          nextCursor: 'next',
        }
  const rows = await list()
  assert.deepEqual(rows, [
    { id: threadId, name: 'Review API', preview: 'Visible preview', updatedAt: 1730012345000 },
    { id: 'long', name: 'n'.repeat(160), preview: 'x'.repeat(319) + '�' },
    { id: 'empty', name: '', preview: '' },
  ])
  assert.equal(calls.length, 2)
  for (const [, args] of calls) {
    assert.equal(args.cwd, p.cwd)
    assert.equal(args.useStateDbOnly, true)
    assert.deepEqual(args.sourceKinds, ['cli', 'vscode', 'appServer', 'exec'])
  }
  assert.deepEqual(c.projects, before)
})

test('preview reads one newest-first page, without claiming the thread, changing activity, or surfacing tool data', async (t) => {
  const { c, calls, changes, responses, preview } = fixture(t)
  const before = structuredClone(c.projects)
  responses['thread/turns/list'] = () => ({
    nextCursor: 'older',
    data: [
      { ...turn('running', [prompt('Inspect'), prompt('No edits')], 'inProgress'), startedAt: 120 },
      {
        ...turn('failed', [answer('PRIVATE hidden')], 'failed'),
        itemsView: 'notLoaded',
        error: 'PRIVATE error',
      },
      {
        ...turn('done', [
          { type: 'developerMessage', text: 'PRIVATE' },
          { type: 'reasoning', text: 'PRIVATE' },
          { type: 'commandExecution', command: 'PRIVATE', aggregatedOutput: 'PRIVATE' },
          { type: 'userMessage', hidden: true, content: prompt('PRIVATE').content },
          {
            type: 'userMessage',
            content: [
              { type: 'image', url: 'PRIVATE' },
              { type: 'text', text: 'Public' },
              { type: 'text', hidden: true, text: 'PRIVATE' },
            ],
          },
          { ...answer('PRIVATE'), phase: 'commentary' },
          { ...answer('PRIVATE'), delivery: { type: 'tool' } },
          { ...files('PRIVATE'), status: 'declined' },
          files('src/index.ts', cwd + '/src/index.ts', cwd + '/README.md'),
          answer('Complete'),
        ]),
        startedAt: 10,
        completedAt: 20,
      },
    ],
  })
  const start = Date.now()
  const result = await preview()
  assert.ok(result.observedAt >= start && result.observedAt <= Date.now())
  assert.deepEqual(result, {
    id: threadId,
    observedAt: result.observedAt,
    truncated: true,
    turns: [
      {
        id: 'running',
        at: 120000,
        status: 'unfinished',
        prompt: 'Inspect\nNo edits',
        files: [],
        truncated: false,
      },
      { id: 'failed', status: 'failed', files: [], truncated: true },
      {
        id: 'done',
        at: 10000,
        status: 'completed',
        prompt: 'Public',
        reply: 'Complete',
        files: ['src/index.ts', 'README.md'],
        truncated: false,
      },
    ],
  })
  assert.deepEqual(
    calls.map(([method]) => method),
    ['thread/list', 'thread/read', 'thread/turns/list', 'thread/read'],
  )
  assert.deepEqual(calls[2][1], { threadId, itemsView: 'full', sortDirection: 'desc', limit: 3 })
  assert.deepEqual(c.projects, before)
  assert.equal(c.threadActivity.marker(threadId), undefined)
  assert.equal(c.loaded.size, 0)
  assert.equal(changes(), 0)
})

test('preview bounds each turn separately and keeps legacy answers only at the end of completed turns', async (t) => {
  const { responses, preview } = fixture(t)
  const legacy = { type: 'agentMessage', text: 'Older answer' }
  const paths = Array.from({ length: 12 }, (_, i) => 'file-' + i)
  responses['thread/turns/list'] = () => ({
    data: [
      turn('large', [
        prompt('x'.repeat(640)),
        files('/outside/PRIVATE', '../PRIVATE', '..\\PRIVATE', 'unsafe\u202epath', ...paths),
        ...Array.from({ length: 220 }, () => ({ type: 'reasoning', text: 'PRIVATE' })),
        answer('y'.repeat(2048)),
      ]),
      { ...turn('legacy', [legacy]), completedAt: 123 },
      turn('interrupted', [legacy], 'interrupted'),
      turn('never-returned', [answer('PRIVATE')]),
    ],
  })
  const result = await preview()
  assert.equal(result.truncated, true)
  assert.deepEqual(result.turns, [
    {
      id: 'large',
      status: 'completed',
      prompt: 'x'.repeat(600),
      reply: 'y'.repeat(1200),
      files: paths.slice(0, 8),
      truncated: true,
    },
    { id: 'legacy', status: 'completed', at: 123000, reply: legacy.text, files: [], truncated: false },
    { id: 'interrupted', status: 'interrupted', files: [], truncated: false },
  ])
  responses['thread/turns/list'] = () => ({ data: [turn('new', [legacy], 'futureStatus')] })
  const latest = await preview()
  assert.equal(latest.truncated, false)
  assert.deepEqual(latest.turns, [{ id: 'new', status: 'unknown', files: [], truncated: false }])
})

test('only a current discovery choice can be read, including during ownership and checkout races', async (t) => {
  const { p, c, calls, responses, preview } = fixture(t)
  for (const args of [
    { threadId: '' },
    { threadId: ['outside'] },
    { threadId: '../private' },
    { cwd },
    { cursor: 'next' },
    { worker: 'alien' },
  ])
    await assert.rejects(preview(args), unavailable)
  p.demo = true
  await assert.rejects(preview(), unavailable)
  p.demo = false
  p.workers.push({ id: 'claimed', codex: threadId })
  await assert.rejects(preview(), unavailable)
  p.workers.pop()
  assert.equal(calls.length, 0)
  responses['thread/list'] = () => ({ data: [{ ...candidate, cwd: '/private' }] })
  await assert.rejects(preview(), unavailable)
  assert.equal(calls.length, 1)
  responses['thread/list'] = () => ({ data: [candidate] })
  for (const wrong of [{ id: 'other' }, { cwd: cwd + '/sub' }, { archived: true }]) {
    responses['thread/read'] = () => ({ thread: { ...candidate, ...wrong } })
    await assert.rejects(preview(), unavailable)
  }
  assert.ok(calls.every(([method]) => method !== 'thread/turns/list'))
  responses['thread/read'] = () => ({ thread: candidate })
  responses['thread/turns/list'] = () => {
    c.projects[0].workers.push({ id: 'new-owner', codex: threadId })
    return { data: [turn('latest', [answer('PRIVATE')])] }
  }
  await assert.rejects(preview(), unavailable)
})

test('late project, connection or remote thread changes discard a previously valid preview', async (t) => {
  for (const change of [
    ({ p }) => (p.cwd = '/moved'),
    ({ c }) => c.connection++,
    ({ client }) => (client.online = false),
    ({ p }) => p.workers.push({ id: 'imported', codex: threadId }),
    ({ c }) => c.projects.pop(),
    (_, thread) => (thread.cwd = '/other'),
    (_, thread) => (thread.id = 'other'),
  ]) {
    const f = fixture(t)
    let reads = 0
    f.responses['thread/read'] = () => {
      const thread = { ...candidate }
      if (++reads === 2) change(f, thread)
      return { thread }
    }
    await assert.rejects(f.preview(), unavailable)
    assert.equal(reads, 2)
  }
})

test('malformed or mixed-identity history and RPC errors cannot expose another transcript', async (t) => {
  const { responses, preview, list } = fixture(t)
  const row = turn('one', [answer('PRIVATE')])
  for (const response of [
    {},
    { threadId: 'other', data: [row] },
    { data: [null] },
    { data: [row, row] },
    { data: [{ ...row, threadId: 'other' }] },
    { data: [{ ...row, cwd: '/other' }] },
    { data: [turn('one', [{ ...answer('PRIVATE'), turnId: 'other' }])] },
  ]) {
    responses['thread/turns/list'] = () => response
    await assert.rejects(preview(), unavailable)
  }
  for (const method of ['thread/turns/list', 'thread/read', 'thread/list']) {
    responses[method] = () => {
      throw new Error('/PRIVATE/token')
    }
    await assert.rejects(preview(), unavailable)
  }
  await assert.rejects(list(), /^Error: Could not read Codex threads\. Check the connection and refresh\.$/)
})

test('one project can preview colliding native IDs only on the selected connection', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const p = makeProject('Shared', cwd, 'main')
  store.save(p)
  const native = (name) =>
    Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      calls: [],
      async rpc(method, params) {
        this.calls.push(method)
        if (method === 'thread/list') return { data: [{ ...candidate, name }] }
        assert.equal(params.threadId, threadId)
        if (method === 'thread/read') return { thread: candidate }
        assert.equal(method, 'thread/turns/list')
        this.duringHistory?.()
        return { data: [{ ...turn('shared-turn', [answer(name)]), threadId }] }
      },
    })
  const primary = native('Personal')
  const work = native('Studio')
  const pool = new CodexPool([
    { id: 'default', name: 'Default', client: primary },
    { id: 'work', name: 'Work', client: work },
  ])
  const c = new Coordinator(store, pool)
  store.db.exec('PRAGMA query_only = ON')
  const read = (type, data) => c.action({ project: p.id, key: id(), type, ...data })
  const list = (accountId) => read('listThreads', { accountId })
  const preview = (threadId, fields) => read('previewThread', { threadId, ...fields })
  const [row] = await list('work')
  assert.equal(row.name, 'Studio')
  assert.notEqual(row.id, threadId)
  assert.equal(primary.calls.length, 0)
  assert.equal((await preview(row.id, { accountId: 'work' })).turns[0].reply, 'Studio')
  assert.equal((await preview(threadId)).turns[0].reply, 'Personal')
  const before = [primary.calls.length, work.calls.length]
  await assert.rejects(preview(row.id), unavailable)
  await assert.rejects(preview(threadId, { accountId: 'work' }), unavailable)
  await assert.rejects(preview(row.id, { accountId: 'missing' }), unavailable)
  for (const invalid of ['default', 'missing', ['work'], '', null, false])
    await assert.rejects(list(invalid), /account/)
  assert.deepEqual([primary.calls.length, work.calls.length], before)
  const reconnect = (client) => {
    client.emit('offline', 'connection lost')
    client.emit('ready')
  }
  work.duringHistory = () => reconnect(primary)
  assert.equal((await preview(row.id, { accountId: 'work' })).turns[0].reply, 'Studio')
  work.duringHistory = () => reconnect(work)
  await assert.rejects(preview(row.id, { accountId: 'work' }), unavailable)
  assert.equal(c.projects[0].workers.length, 0)
})
