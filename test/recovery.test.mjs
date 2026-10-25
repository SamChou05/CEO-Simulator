import assert from 'node:assert/strict'
import test from 'node:test'
import { readRecovery, readStopState } from '../server/recovery/index.mjs'

function fixture({ delivery = false } = {}) {
  const worker = { id: 'agent', codex: 'bound-thread', cwd: '/project/isolated' }
  const attempt = {
    id: 'attempt',
    worker: worker.id,
    turn: 'exact-turn',
    cwd: worker.cwd,
    status: 'interrupted',
  }
  const task = { id: 'assignment', worker: worker.id, status: 'interrupted', attempts: [attempt] }
  const message = {
    id: 'delivery',
    to: worker.id,
    attempt: attempt.id,
    state: 'received',
    attempts: [attempt],
  }
  const p = {
    id: 'project',
    cwd: '/project',
    workers: [worker],
    tasks: delivery ? [] : [task],
    messages: delivery ? [message] : [],
  }
  const a = {
    worker: worker.id,
    attempt: attempt.id,
    ...(delivery ? { message: message.id } : { task: task.id }),
  }
  const calls = []
  const thread = { id: worker.codex, cwd: worker.cwd, status: { type: 'idle' }, preview: 'sensitive preview' }
  const turn = {
    id: attempt.turn,
    status: 'completed',
    startedAt: 100,
    completedAt: 105,
    itemsView: 'notLoaded',
    items: [],
  }
  const entry = (item, turnId = attempt.turn) => ({ turnId, item })
  const final = (text) => ({ type: 'agentMessage', phase: 'final_answer', text })
  const items = [entry(final('Deployed locally.'))]
  const responses = {
    'thread/read': () => ({ thread }),
    'thread/turns/list': () => ({ data: [turn], nextCursor: null }),
    'thread/items/list': () => ({ data: items, nextCursor: null }),
  }
  const client = {
    online: true,
    async rpc(method, params) {
      calls.push([method, params])
      return responses[method](params)
    },
  }
  return {
    p,
    a,
    client,
    worker,
    task,
    message,
    attempt,
    thread,
    turn,
    items,
    entry,
    final,
    calls,
    responses,
    read: () => readRecovery(client, p, a),
  }
}

test('exact turn reconciliation reads only the bound thread, filters evidence and leaves Relay untouched', async () => {
  const f = fixture()
  const before = structuredClone(f.p)
  const { turn, items, entry, final } = f
  f.responses['thread/turns/list'] = ({ cursor }) =>
    cursor
      ? { data: [turn], nextCursor: null }
      : { data: [{ ...turn, id: 'unrelated', items: [final('sensitive turn')] }], nextCursor: 'older' }
  items.unshift(
    entry(final('sensitive unrelated item'), 'unrelated'),
    entry({ type: 'agentMessage', phase: 'commentary', text: 'sensitive progress' }),
    entry({ type: 'userMessage', content: 'sensitive input' }),
    entry({ type: 'reasoning', summary: ['sensitive reasoning'] }),
    entry({ type: 'commandExecution', command: 'sensitive command', aggregatedOutput: 'sensitive output' }),
    entry({ type: 'fileChange', status: 'failed', changes: [{ path: 'sensitive-failed' }] }),
    entry({
      type: 'fileChange',
      status: 'completed',
      changes: [
        { path: '/project/isolated/api.js', diff: 'sensitive patch' },
        { path: 'api.js' },
        { path: 'test/auth.js' },
        { path: '../../sensitive-file' },
        { path: '/project/isolated-other/sensitive-file' },
      ],
    }),
    entry({ type: 'agentMessage', phase: null, text: 'sensitive older text' }),
  )
  const result = await f.read()
  assert.equal(result.state, 'completed')
  assert.equal(result.turn, 'exact-turn')
  assert.equal(result.attempt, 'attempt')
  assert.equal(result.reply, 'Deployed locally.')
  assert.deepEqual(result.files, ['api.js', 'test/auth.js'])
  assert.equal(result.startedAt, 100000)
  assert.equal(result.completedAt, 105000)
  assert.ok(result.checkedAt > 0)
  assert.doesNotMatch(JSON.stringify(result), /sensitive/)
  assert.deepEqual(
    f.calls.map(([method]) => method),
    ['thread/read', 'thread/turns/list', 'thread/turns/list', 'thread/items/list'],
  )
  assert.deepEqual(f.calls[0][1], { threadId: 'bound-thread', includeTurns: false })
  assert.ok(f.calls.every(([, args]) => args.threadId === 'bound-thread'))
  assert.equal(f.calls[1][1].itemsView, 'notLoaded')
  assert.equal(f.calls[2][1].cursor, 'older')
  assert.equal(f.calls[3][1].turnId, 'exact-turn')
  assert.deepEqual(f.p, before)
})

test('only the newest matching in-progress turn on an active thread is reported active', async () => {
  const f = fixture()
  f.thread.status = { type: 'active', activeFlags: [] }
  f.turn.status = 'inProgress'
  f.turn.completedAt = null
  f.items.length = 0
  const active = await f.read()
  assert.equal(active.state, 'active')
  assert.equal(active.threadActive, true)
  assert.equal(active.completedAt, undefined)
  f.responses['thread/turns/list'] = () => ({ data: [{ ...f.turn, id: 'other' }, f.turn] })
  assert.equal((await f.read()).state, 'unknown')
  f.responses['thread/turns/list'] = () => ({ data: [f.turn] })
  f.thread.status = { type: 'notLoaded' }
  assert.equal((await f.read()).state, 'unknown')
  f.thread.status = { type: 'active' }
  f.turn.status = 'completed'
  assert.equal((await f.read()).state, 'completed')
})

test('a dedicated message attempt can be inspected without borrowing the sender’s task or output', async () => {
  const f = fixture({ delivery: true })
  f.message.task = 'other-task'
  f.message.from = 'sender'
  f.turn.status = 'interrupted'
  f.items[0] = f.entry({ type: 'agentMessage', text: 'Partial reply', phase: null })
  const result = await f.read()
  assert.equal(result.state, 'interrupted')
  assert.equal(result.reply, 'Partial reply')
  assert.equal(f.message.state, 'received')
  f.attempt.status = 'failed'
  f.turn.status = 'failed'
  f.turn.error = { message: 'sensitive diagnostic' }
  const failed = await f.read()
  assert.equal(failed.state, 'failed')
  assert.doesNotMatch(JSON.stringify(failed), /sensitive/)
  f.message.attempt = 'newer'
  await assert.rejects(f.read)
})

test('forged scopes and stale or inappropriate attempts are refused before any RPC', async () => {
  const cases = [
    (f) => {
      f.p.demo = true
    },
    (f) => {
      f.a.worker = 'foreign'
    },
    (f) => {
      f.a.task = 'other'
    },
    (f) => {
      f.a.project = 'other'
    },
    (f) => {
      f.a.attempt = 'other'
    },
    (f) => {
      f.a.message = 'also-a-message'
    },
    (f) => {
      f.a.threadId = 'other'
    },
    (f) => {
      f.a.turn = 'other'
    },
    (f) => {
      f.a.cursor = 'other'
    },
    (f) => {
      f.worker.archived = true
    },
    (f) => {
      f.worker.run = { turn: 'other' }
    },
    (f) => {
      f.task.worker = 'other'
    },
    (f) => {
      f.task.status = 'completed'
    },
    (f) => {
      f.attempt.status = 'completed'
    },
    (f) => {
      f.attempt.cwd = '/different'
    },
    (f) => {
      f.attempt.worker = 'other'
    },
    (f) => {
      f.task.attempts.push({ ...f.attempt, id: 'newer' })
    },
  ]
  for (const change of cases) {
    const f = fixture()
    change(f)
    await assert.rejects(f.read)
    assert.equal(f.calls.length, 0)
  }
})

test('an absent turn ID, offline client, missing match or mismatched checkout never falls back to a nearby turn', async () => {
  const f = fixture()
  delete f.attempt.turn
  assert.equal((await f.read()).state, 'unknown')
  f.attempt.turn = 'unconfirmed'
  f.client.online = false
  assert.equal((await f.read()).state, 'unknown')
  assert.equal(f.calls.length, 0)
  f.client.online = true
  assert.equal((await f.read()).state, 'unknown')
  f.thread.id = 'wrong'
  assert.equal((await f.read()).state, 'unknown')
  f.thread.id = f.worker.codex
  f.thread.cwd = '/other'
  assert.equal((await f.read()).state, 'unknown')
  assert.equal(f.calls.filter(([method]) => method === 'thread/turns/list').length, 1)
  assert.ok(!f.calls.some(([method]) => method === 'thread/items/list'))
})

test('bounded pagination handles repeating cursors, excessive pages, oversized evidence and unavailable items', async () => {
  const f = fixture()
  f.responses['thread/turns/list'] = () => ({ data: [], nextCursor: 'cycle' })
  assert.equal((await f.read()).truncated, true)
  assert.equal(f.calls.length, 3)
  f.calls.length = 0
  f.responses['thread/turns/list'] = () => ({ data: [], nextCursor: 'next-' + f.calls.length })
  assert.equal((await f.read()).state, 'unknown')
  assert.equal(f.calls.length, 5)
  f.responses['thread/turns/list'] = () => ({ data: [f.turn] })
  f.items[0] = f.entry(f.final('A'.repeat(100000)))
  f.items.push(
    f.entry({
      type: 'fileChange',
      status: 'completed',
      changes: Array.from({ length: 1000 }, (_, i) => ({ path: 'src/' + i + '.ts' })),
    }),
  )
  const bounded = await f.read()
  assert.equal(bounded.truncated, true)
  assert.equal(bounded.reply.length, 2400)
  assert.equal(bounded.files.length, 10)
  f.responses['thread/items/list'] = () => {
    throw new Error('sensitive tool error')
  }
  const partial = await f.read()
  assert.equal(partial.state, 'completed')
  assert.equal(partial.truncated, true)
  assert.doesNotMatch(JSON.stringify(partial), /sensitive/)
  f.responses['thread/read'] = () => {
    throw new Error('sensitive path')
  }
  const unavailable = await f.read()
  assert.equal(unavailable.state, 'unknown')
  assert.doesNotMatch(JSON.stringify(unavailable), /sensitive/)
})

test('a reassignment or rebind during a read invalidates the result', async () => {
  const f = fixture()
  f.responses['thread/items/list'] = () => {
    f.worker.codex = 'rebound'
    return { data: f.items }
  }
  await assert.rejects(f.read, /thread changed/)
})

test('Check turn and stop recovery reject conflicting thread IDs before inspecting evidence', async () => {
  for (const method of ['thread/read', 'thread/turns/list', 'turn', 'thread']) {
    const f = fixture()
    if (method === 'turn' || method === 'thread') f[method].threadId = 'other'
    else {
      const original = f.responses[method]
      f.responses[method] = () => ({ ...original(), threadId: 'other' })
    }
    const report = await f.read()
    assert.equal(report.state, 'unknown')
    assert.equal(report.reply, undefined)
    assert.equal(
      await readStopState(f.client, { threadId: f.worker.codex, turnId: f.turn.id, cwd: f.worker.cwd }),
      'changed',
    )
    assert.ok(!f.calls.some(([name]) => name === 'thread/items/list'))
  }
})

test('a mismatched item page, record or item hides all evidence, including earlier file names', async () => {
  for (const invalid of ['pageThread', 'pageTurn', 'row', 'itemThread', 'itemTurn', null]) {
    const f = fixture()
    const threadId = f.worker.codex
    const turnId = f.turn.id
    const file = f.entry({ type: 'fileChange', status: 'completed', changes: [{ path: 'result.js' }] })
    const row = f.entry({ ...f.final('Private reply'), threadId, turnId })
    row.threadId = threadId
    const page = { threadId, turnId, data: [file, row] }
    if (invalid === 'pageThread') page.threadId = 'other'
    if (invalid === 'pageTurn') page.turnId = 'other'
    if (invalid === 'row') row.threadId = 'other'
    if (invalid === 'itemThread') row.item.threadId = 'other'
    if (invalid === 'itemTurn') row.item.turnId = 'other'
    f.responses['thread/read'] = () => ({ thread: f.thread, threadId })
    f.responses['thread/turns/list'] = () => ({ data: [{ ...f.turn, threadId }], threadId })
    f.responses['thread/items/list'] = () => page
    const result = await f.read()
    assert.equal(result.state, 'completed')
    assert.equal(result.truncated, !!invalid)
    assert.deepEqual(result.files, invalid ? [] : ['result.js'])
    assert.equal(result.reply, invalid ? undefined : 'Private reply')
  }
})

test('Check turn never surfaces hidden files or private and tool-directed replies', async () => {
  for (const flags of [
    { hidden: true },
    { visibility: 'private' },
    { delivery: 'tool' },
    { visible: false },
  ]) {
    const f = fixture()
    f.items.length = 0
    f.items.push(
      f.entry({ ...f.final('private final'), ...flags }),
      f.entry({ type: 'agentMessage', text: 'private legacy', ...flags }),
      f.entry({ type: 'fileChange', changes: [{ path: 'secret.ts' }], status: 'completed', ...flags }),
    )
    const result = await f.read()
    assert.equal(result.state, 'completed')
    assert.equal(result.reply, undefined)
    assert.deepEqual(result.files, [])
  }
})
