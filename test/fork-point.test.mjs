import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { conversation } from '../server/conversation.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const text = 'Repeated answer · 🧪\n'
const digest = createHash('sha256').update(JSON.stringify(text)).digest('hex')
const point = { item: 'reply-2', digest }
const turn = (n) => ({
  id: 'turn-' + n,
  startedAt: 1000 + n,
  completedAt: 1001 + n,
  status: 'completed',
  itemsView: 'full',
  items: [
    {
      id: 'u-' + n,
      type: 'userMessage',
      clientId: 'client-' + n,
      content: [{ type: 'text', text: 'prompt ' + n }],
    },
    { id: 'reply-' + n, type: 'agentMessage', phase: 'final_answer', text },
  ],
})

// Use the real history reader with one turn per page to exercise older replies.
function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const cwd = temporaryRepository(t)
  const seed = makeProject('Project', cwd, 'main')
  const source = [1, 2, 3].map(turn)
  const copy = structuredClone(source.slice(0, 2))
  const chat = conversation(source)
  chat[0].text = 'Local display only'
  chat.unshift({ id: 'local', text: 'Local note', role: 'agent', at: 0 })
  seed.workers = [
    { id: 'source', name: 'Bee', role: 'Engineer', codex: 'original', managedDelegation: true, chat },
  ]
  db.save(seed)
  const original = { id: 'original', cwd, historyMode: 'paginated', status: { type: 'idle' } }
  const child = { ...structuredClone(original), id: 'forked', forkedFromId: original.id }
  const response = { thread: { ...structuredClone(child), turns: structuredClone(copy) }, cwd }
  const hooks = {}
  const requests = []
  const client = Object.assign(new Codex(), {
    online: true,
    signedIn: true,
    models: [{ id: 'choice', efforts: ['high'] }],
    rpc: async (method, params) => {
      requests.push({ method, params })
      await hooks[method]?.(params)
      const parent = params.threadId === 'original'
      if (method === 'thread/read') return structuredClone({ thread: parent ? original : child })
      if (method === 'thread/turns/list') {
        assert.equal(params.itemsView, 'full')
        assert.equal(params.sortDirection, 'desc')
        const rows = parent ? source : copy
        const i = params.cursor == null ? rows.length - 1 : Number(params.cursor)
        return { data: i >= 0 ? [structuredClone(rows[i])] : [], nextCursor: i > 0 ? String(i - 1) : null }
      }
      if (method === 'thread/fork') return structuredClone(response)
      if (method === 'thread/name/set') return {}
      throw new Error('Unexpected request: ' + method)
    },
  })
  const c = new Coordinator(db, client)
  const [p] = c.projects
  const [w] = p.workers
  const command = {
    type: 'worker',
    key: id(),
    project: p.id,
    fork: w.id,
    forkPoint: point,
    name: 'Alternative',
    role: 'Review',
    model: 'choice',
    effort: 'high',
    instructions: 'Use tests',
    receiveDelegation: false,
  }
  const run = (fields = {}) => c.action({ ...command, ...fields })
  const calls = (method) => requests.filter((r) => r.method === method).map((r) => r.params)
  return {
    db,
    c,
    p,
    w,
    cwd,
    source,
    copy,
    original,
    child,
    response,
    hooks,
    requests,
    client,
    command,
    run,
    calls,
  }
}

function notAttached(f) {
  assert.equal(f.p.workers.length, 1)
  assert.equal(f.db.load()[0].workers.length, 1)
  assert.equal(f.c.loaded.has('forked'), false)
  assert.equal(f.calls('turn/start').length, 0)
  assert.equal(f.calls('thread/archive').length, 0)
  assert.deepEqual(f.db.history(f.p), [])
}

test('a verified older fork keeps only provider history, settings and a stable source link across restart', async (t) => {
  const f = fixture(t)
  const before = structuredClone(f.w)
  const [first, replay] = await Promise.all([f.run(), f.run()])
  assert.equal(first, replay)
  const w = f.p.workers.find((w) => w.id === first)
  assert.deepEqual(w.chat, conversation(f.copy))
  assert.equal(w.chat.at(-1).id, point.item)
  assert.deepEqual(w.forkPoint, { worker: f.w.id, turn: 'turn-2', ...point, at: 1003000 })
  assert.equal(w.codex, 'forked')
  assert.equal(w.managedDelegation, true)
  assert.equal(w.receiveDelegation, false)
  assert.equal(w.effort, 'high')
  assert.equal(w.instructions, 'Use tests')
  assert.deepEqual(f.w, before)
  assert.deepEqual(f.p.tasks, [])
  assert.deepEqual(f.p.messages, [])
  assert.deepEqual(f.calls('turn/start'), [])
  assert.deepEqual(f.calls('thread/name/set'), [{ threadId: 'forked', name: 'Alternative' }])
  const [fork] = f.calls('thread/fork')
  assert.equal(fork.threadId, 'original')
  assert.equal(fork.cwd, f.cwd)
  assert.equal(fork.model, 'choice')
  assert.equal(fork.lastTurnId, 'turn-2')
  assert.equal(fork.excludeTurns, false)
  assert.equal(fork.deferGoalContinuation, true)
  assert.equal(fork.config['features.goals'], false)
  const cold = new Coordinator(f.db, f.client)
  assert.equal(await cold.action(f.command), first)
  assert.equal(f.calls('thread/fork').length, 1)
  assert.deepEqual(cold.projects[0].workers[1].forkPoint, w.forkPoint)
  assert.deepEqual(cold.projects[0].workers[1].chat, w.chat)
})

test('an ordinary full fork retains its existing behavior', async (t) => {
  const f = fixture(t)
  const w = await f.run({ forkPoint: undefined })
  const [rpc] = f.calls('thread/fork')
  assert.ok(!Object.hasOwn(rpc, 'lastTurnId'))
  assert.equal(rpc.excludeTurns, true)
  assert.equal(f.p.workers[1].id, w)
  assert.equal(f.p.workers[1].forkPoint, undefined)
  assert.deepEqual(f.p.workers[1].chat, f.w.chat)
  assert.deepEqual(f.calls('thread/turns/list'), [])
})

test('invalid selections cannot degrade into a full fork, import or blank worker', async (t) => {
  const f = fixture(t)
  for (const bad of [
    { forkPoint: null },
    { forkPoint: {} },
    { forkPoint: { ...point, digest: 'stale' } },
    { forkPoint: { ...point, item: 'wrong' } },
    { fork: undefined },
    { fork: f.w.name },
    { importId: 'other' },
  ]) {
    await assert.rejects(f.run(bad))
  }
  assert.deepEqual(f.requests, [])
  notAttached(f)
})

for (const [label, alter] of [
  ['demo', (f) => (f.p.demo = true)],
  ['active', (f) => (f.w.run = { turn: 'busy' })],
  ['archiving', (f) => f.c.archiving.add(f.w)],
  ['missing Codex binding', (f) => delete f.w.codex],
  ['changed reply', (f) => (f.w.chat.find((row) => row.id === point.item).text += 'changed')],
  ['ambiguous local reply', (f) => f.w.chat.push({ ...f.w.chat.find((row) => row.id === point.item) })],
  ['unfinished reply', (f) => delete f.w.chat.find((row) => row.id === point.item).completedReply],
  ['planning', (f) => (f.w.chat.find((row) => row.id === point.item).planningReply = true)],
  ['online source became active', (f) => (f.original.status = { type: 'active' })],
  [
    'legacy import',
    (f) => {
      f.w.imported = true
      f.original.historyMode = 'legacy'
    },
  ],
  ['wrong source checkout', (f) => (f.original.cwd += '/other')],
  [
    'history unavailable',
    (f) =>
      (f.hooks['thread/turns/list'] = () => {
        throw new Error('Unavailable')
      }),
  ],
  ['duplicate provider reply', (f) => (f.source[2].items.at(-1).id = point.item)],
  ['duplicate turn ID', (f) => (f.source[2].id = 'turn-2')],
  ['missing provider reply', (f) => f.source[1].items.pop()],
  ['changed provider reply', (f) => (f.source[1].items.at(-1).text = 'Changed')],
  ['legacy provider reply', (f) => delete f.source[1].items.at(-1).phase],
  ['non-final phase', (f) => (f.source[1].items.at(-1).phase = 'commentary')],
  ['later item in selected turn', (f) => f.source[1].items.push({ ...turn(4).items[1] })],
  ['interrupted selected turn', (f) => (f.source[1].status = 'interrupted')],
  ['partial history', (f) => (f.source[0].itemsView = 'summary')],
  [
    'archived while reading',
    (f) =>
      (f.hooks['thread/turns/list'] = () => {
        f.w.archived = true
      }),
  ],
]) {
  test('rejects ' + label + ' before creating a remote fork', async (t) => {
    const f = fixture(t)
    alter(f)
    await assert.rejects(f.run())
    assert.deepEqual(f.calls('thread/fork'), [])
    notAttached(f)
  })
}

function attachElsewhere(f) {
  const other = makeProject('Other', '/other', 'main')
  other.workers = [{ id: 'also-bound', codex: 'forked', chat: [] }]
  f.c.projects.push(other)
}

for (const [label, alter] of [
  ['ignored turn boundary', (f) => f.response.thread.turns.push(f.source[2])],
  ['missing earlier turn', (f) => f.response.thread.turns.shift()],
  ['same text from another turn', (f) => (f.response.thread.turns[1].id = 'turn-3')],
  ['modified tool or user input', (f) => (f.response.thread.turns[0].items[0].content[0].text = 'Other')],
  ['unrelated fork', (f) => (f.response.thread.forkedFromId = 'different')],
  ['same thread as source', (f) => (f.response.thread.id = 'original')],
  ['wrong child checkout', (f) => (f.response.thread.cwd += '/other')],
  ['child already in another project', attachElsewhere],
  ['connection changed', (f) => (f.hooks['thread/fork'] = () => f.c.connection++)],
]) {
  test('never renames or attaches an unverified child: ' + label, async (t) => {
    const f = fixture(t)
    alter(f)
    await assert.rejects(f.run())
    assert.equal(f.calls('thread/fork').length, 1)
    assert.deepEqual(f.calls('thread/name/set'), [])
    notAttached(f)
  })
}

for (const [label, alter] of [
  [
    'source changed under repeated reply',
    (f) => (f.source[0].items[0].content[0].text = 'Replaced first prompt'),
  ],
  ['target turn ID changed', (f) => (f.source[1].id = 'another-turn')],
  ['extra turn on readback', (f) => f.copy.push(f.source[2])],
  ['changed child checkout', (f) => (f.child.cwd += '/other')],
  ['renamed worker started work elsewhere', (f) => (f.child.status = { type: 'active' })],
  ['another project imported the child', attachElsewhere],
  ['source started a turn', (f) => (f.w.run = { turn: 'active' })],
  ['local source was edited', (f) => (f.w.chat.find((row) => row.id === point.item).text = 'Changed')],
]) {
  test('rechecks before committing when ' + label, async (t) => {
    const f = fixture(t)
    f.hooks['thread/name/set'] = () => alter(f)
    await assert.rejects(f.run())
    assert.equal(f.calls('thread/fork').length, 1)
    assert.equal(f.calls('thread/name/set').length, 1)
    notAttached(f)
  })
}

test('storage failure does not publish the verified child or transfer lead authority', async (t) => {
  const f = fixture(t)
  f.w.lead = true
  f.db.db.exec(
    "CREATE TEMP TRIGGER fault BEFORE INSERT ON projects BEGIN SELECT RAISE(ABORT,'write failed'); END",
  )
  await assert.rejects(
    f.run({ lead: true, expectedLeadId: f.w.id }),
    /Check the Codex thread list.*write failed/,
  )
  assert.equal(f.w.lead, true)
  notAttached(f)
})

test('earlier planning replies keep their restriction without copying a local replacement', async (t) => {
  const f = fixture(t)
  const prior = f.w.chat.find((row) => row.id === 'reply-1')
  prior.planningReply = true
  prior.text = 'Local replacement'
  await f.run()
  const inherited = f.p.workers[1].chat.find((row) => row.id === prior.id)
  assert.equal(inherited.text, text)
  assert.equal(inherited.planningReply, true)
  assert.equal(inherited.completedReply, undefined)
})

test('a lost RPC response is never retried as a full fork', async (t) => {
  const f = fixture(t)
  f.hooks['thread/fork'] = () => {
    throw new Error('Private response detail')
  }
  await assert.rejects(f.run(), /Check the Codex thread list/)
  assert.equal(f.calls('thread/fork').length, 1)
  assert.equal(f.calls('thread/fork')[0].lastTurnId, 'turn-2')
  notAttached(f)
})

test('a receipt for the selected point cannot confirm another item with identical text', async (t) => {
  const f = fixture(t)
  const other = { forkPoint: { ...point, item: 'reply-1' } }
  const pending = f.run()
  await assert.rejects(f.run(other), /different action/)
  await pending
  const restart = new Coordinator(f.db, f.client)
  await assert.rejects(restart.action({ ...f.command, ...other }), /different action/)
  assert.equal(f.calls('thread/fork').length, 1)
})
