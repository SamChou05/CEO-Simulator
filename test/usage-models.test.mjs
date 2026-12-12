import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

const source = await readFile(new URL('../src/usage/modelHistory.ts', import.meta.url), 'utf8')
const { modelHistory, selectRuns, summarizeRuns } = await import(
  'data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source))
)
const primary = { model: 'Alpha', effort: 'high' }
const run = (n, settings, meter) => ({
  id: 'run-' + n,
  turn: 'turn-' + n,
  worker: 'A',
  startedAt: n,
  status: 'completed',
  settings,
  meter,
})

test('actual snapshots preserve sent settings across a lost confirmation, retry and reassignment', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const seed = makeProject('History', '/fixture', 'main')
  seed.workers = ['A', 'B'].map((name) => ({ id: name, name, chat: [], codex: name }))
  store.save(seed)
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    accountDefault: 'Unconfirmed',
  })
  const sent = []
  client.rpc = async (method, args) => {
    if (method !== 'turn/start') return {}
    sent.push(args.model)
    if (sent.length === 1) throw new Error('Lost acknowledgement')
    return { turn: { id: id() } }
  }
  const c = new Coordinator(store, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects
  const [a, b] = p.workers
  const act = async (type, fields) => {
    const result = await c.action({ type, project: p.id, key: id(), ...fields })
    await flush()
    return result
  }
  const task = await act('task', { worker: 'A', title: 'Review' })
  client.accountDefault = 'Alpha'
  await act('resume', { id: task })
  client.emit('event', {
    method: 'thread/tokenUsage/updated',
    params: {
      threadId: 'A',
      turnId: a.run.turn,
      tokenUsage: { total: { totalTokens: 10000 }, last: { totalTokens: 12 } },
    },
  })
  await c.finish(p, a, { id: a.run.turn, status: 'interrupted' })
  client.accountDefault = 'Beta'
  await act('reassign', { id: task, worker: 'B' })
  await c.finish(p, b, { id: b.run.turn, status: 'completed' })
  client.accountDefault = 'Current'
  const [project] = c.snapshot().projects
  assert.deepEqual(sent, ['Unconfirmed', 'Alpha', 'Beta'])
  assert.ok(project.workers.every((w) => w.nextSettings.model === 'Current'))
  const { confirmed, named, unconfirmed, rows } = modelHistory(project)
  assert.deepEqual([confirmed, named, unconfirmed], [2, 2, 1])
  assert.deepEqual(
    rows.map(([, r]) => [r.name, r.runs, r.tokens, r.partial]),
    [
      ['Alpha', 1, 12, true],
      ['Beta', 1, undefined, true],
    ],
  )
})

test('each distinct attempt counts once across tasks, message batches and shared turn IDs', () => {
  const retry = { ...run(4, primary, { tokens: 5 }), turn: 'turn-1', worker: 'B', deferred: ['context'] }
  const p = {
    tasks: [{ id: 'same', title: 'Task', attempts: [run(1, primary, { tokens: 0 }), retry] }],
    messages: [
      {
        id: 'same',
        text: 'Reply',
        task: 'same',
        attempts: [
          { ...run(3, { model: 'Alpha', effort: 'low' }, { tokens: 8 }), deliveries: ['same', 'peer'] },
          run(2, primary, { tokens: 21 }),
        ],
      },
      { id: 'peer', attempt: 'run-3' },
      { id: 'context', attempt: 'run-4' },
    ],
  }
  const saved = structuredClone(p)
  const { rows, confirmed, unconfirmed } = modelHistory(p)
  assert.deepEqual([confirmed, unconfirmed, rows.length], [4, 0, 1])
  const [[, model]] = rows
  assert.deepEqual([model.runs, model.tokens, model.partial], [4, 34, false])
  const high = model.efforts.get('high')
  assert.deepEqual(
    [high.runs, high.tokens, high.latest],
    [3, 26, { kind: 'task', id: 'same', title: 'Task', at: 4 }],
  )
  assert.deepEqual(model.efforts.get('low').latest, { kind: 'message', id: 'same', title: 'Reply', at: 3 })
  assert.deepEqual(p, saved)
})

test('missing settings, omitted overrides and partial readings never inherit current defaults or totals', () => {
  const { rows, confirmed, named, unconfirmed, ambiguous } = modelHistory({
    model: 'Current',
    effort: 'medium',
    usage: { workers: [{ worker: 'A', tokens: 123456 }] },
    tasks: [
      {
        id: 't',
        title: 'History',
        attempts: [
          run(1, undefined),
          run(2, {}, { tokens: 0 }),
          run(3, { effort: 'high' }, { tokens: 8, partial: true }),
          run(4, primary),
          run(5, primary, { tokens: 22 }),
          { ...run(6, { model: 'Beta' }, { tokens: 0 }), status: 'working' },
          { ...run(7, primary, { tokens: 10 }), turn: ' ' },
          run(8, primary),
        ],
      },
    ],
    messages: [{ id: 'm', attempts: [run(8, primary), run(9, { model: 'Gamma' }, { tokens: -1 })] }],
  })
  assert.deepEqual([confirmed, named, unconfirmed, ambiguous], [7, 4, 1, 2])
  const byName = new Map(rows.map(([, r]) => [r.name, r]))
  assert.equal(byName.has('Current'), false)
  assert.deepEqual([...byName.get('Model unspecified').efforts.keys()], ['', 'high'])
  assert.equal(byName.get('Settings unknown').tokens, undefined)
  assert.equal(byName.get('Gamma').tokens, undefined)
  for (const [model, tokens] of [
    ['Model unspecified', 8],
    ['Alpha', 22],
    ['Beta', 0],
  ]) {
    assert.equal(byName.get(model).tokens, tokens)
    assert.equal(byName.get(model).partial, true)
  }
})

test('ambiguous source IDs cannot redirect links and unsafe token sums remain unknown', () => {
  const p = {
    tasks: [
      { id: 'a', attempts: [run(1, primary)] },
      { id: 'a', attempts: [run(2, primary)] },
    ],
    messages: [
      {
        id: 'a',
        text: 'Inspect',
        attempts: [
          run(3, primary, { tokens: Number.MAX_SAFE_INTEGER }),
          run(4, primary, { tokens: 1 }),
          run(5, primary, { tokens: 4 }),
        ],
      },
    ],
  }
  const { ambiguous, rows } = modelHistory(p)
  assert.equal(ambiguous, 2)
  const [[, model]] = rows
  assert.equal(model.runs, 3)
  assert.equal(model.tokens, null)
})

test('run inspection uses the same confirmation rules and preserves source ordinals and workers', () => {
  const p = {
    tasks: [
      {
        id: 'shared',
        title: 'Edit',
        worker: 'B',
        attempts: [
          { ...run(1, primary, { tokens: 700 }), turn: undefined },
          { ...run(2, primary, { tokens: 8 }), worker: 'A', deferred: ['context'] },
          run(3, primary),
          run(4, {}, { tokens: 0 }),
        ],
      },
    ],
    messages: [
      {
        id: 'shared',
        text: 'Check',
        task: 'shared',
        to: 'B',
        attempts: [
          run(3, primary),
          { ...run(5, primary, { tokens: 20 }), worker: 'B', deliveries: ['shared', 'other'] },
        ],
      },
      { id: 'other', attempt: 'run-5' },
    ],
  }
  assert.deepEqual(modelHistory(p).runs, [])
  const { runs, confirmed } = modelHistory(p, true)
  assert.equal(confirmed, runs.length)
  assert.deepEqual(
    runs.map((r) => [r.source.kind, r.source.id, r.number, r.attempt.worker]),
    [
      ['task', 'shared', 2, 'A'],
      ['task', 'shared', 4, 'A'],
      ['message', 'shared', 2, 'B'],
    ],
  )
  const filter = { days: 0, order: 'tokens', model: 'model:Alpha', effort: 'high' }
  const results = (params) => selectRuns(runs, { ...filter, ...params }, 100).matches.map((r) => r.attempt.id)
  assert.deepEqual(results({}), ['run-5', 'run-2'])
  assert.deepEqual(results({ model: 'omitted', effort: '' }), ['run-4'])
  assert.deepEqual(results({ model: 'removed' }), [])
  assert.deepEqual(results({ effort: 'removed' }), [])
})

test('the latest work link agrees with chronological order when earlier records lack valid dates', () => {
  const tasks = [undefined, Number.MAX_SAFE_INTEGER, 1000].map((startedAt, i) => ({
    id: 'task-' + i,
    title: 'Work ' + i,
    attempts: [{ ...run(i, primary), startedAt }],
  }))
  const { rows, runs } = modelHistory({ tasks, messages: [] }, true)
  const { matches } = selectRuns(runs, { days: 0, order: 'newest' }, 2000)
  assert.equal(matches[0].source.id, 'task-2')
  assert.deepEqual(rows[0][1].efforts.get('high').latest, matches[0].source)
  assert.equal(selectRuns(runs, { days: 1, order: 'newest' }, 2000).matches.length, 1)
})

test('rolling windows include exact boundaries, age out and sort missing readings after a reported zero', () => {
  const day = 86_400_000
  const now = 10 * day
  const readings = [
    [now - day, 0],
    [now - 7 * day, 99999],
    [now - 1, undefined],
    [now - 5, 10],
    [now - 4, 10],
    [now, Number.MAX_SAFE_INTEGER + 1],
    [now - 8 * day, 100000],
    [now + 100, 400],
    [NaN, 500],
    [now - 1, -1],
  ]
  const tasks = [
    {
      id: 't',
      title: 'Inspect',
      attempts: readings.map(([startedAt, tokens], i) => ({
        ...run(i, primary, { tokens, partial: i === 4 }),
        startedAt,
        endedAt: now,
      })),
    },
  ]
  const { runs } = modelHistory({ tasks, messages: [] }, true)
  const before = structuredClone(runs)
  const query = (days, order = 'tokens', at = now) => selectRuns(runs, { days, order }, at)
  const indices = (result) => result.matches.map((r) => r.number - 1)
  assert.deepEqual(indices(query(1)), [4, 3, 0, 5, 2, 9])
  assert.equal(query(1).wakeAt, now + 1)
  assert.deepEqual(indices(query(7)), [1, 4, 3, 0, 5, 2, 9])
  assert.deepEqual(indices(query(1, 'newest')), [5, 2, 9, 4, 3, 0])
  assert.deepEqual(indices(query(1, 'tokens', now + 1)), [4, 3, 5, 2, 9])
  assert.equal(query(1, 'tokens', now + 1).wakeAt, now + 100)
  assert.equal(query(0).wakeAt, Infinity)
  assert.equal(indices(query(0, 'newest')).at(-1), 8)
  assert.deepEqual(runs, before)
})

test('project comparisons use the drilldown window and whole-run meters, never ledger totals', () => {
  const day = 86_400_000
  const now = 10 * day
  const meter = (n, startedAt, tokens) => ({ ...run(n, primary, { tokens }), startedAt })
  const tasks = [
    {
      id: 't',
      attempts: [
        meter(1, now - day, 0),
        meter(2, now - 7 * day, 30),
        meter(3, now - 8 * day, 800),
        meter(4, now - 1, 800),
        { ...meter(5, now, 777), turn: undefined },
      ],
    },
  ]
  const messages = [
    {
      id: 't',
      attempts: [
        meter(4, now - 9 * day, 800), // Ambiguous even though the duplicate is outside this week.
        meter(6, now - 1, undefined),
        meter(7, undefined, 60),
        meter(8, now + 25, 80),
      ],
    },
  ]
  const { runs, unconfirmed, ambiguous } = modelHistory({ tasks, messages }, true)
  assert.deepEqual([unconfirmed, ambiguous], [1, 2])
  for (const [days, count, tokens, undated, wakeAt] of [
    [1, 2, 0, 1, now + 1],
    [7, 3, 30, 1, now + 1],
    [0, 6, 970, 0, Infinity],
  ]) {
    const summary = summarizeRuns(runs, days, now)
    const selected = selectRuns(runs, { days, order: 'tokens' }, now)
    assert.deepEqual(summary, { runs: count, tokens, partial: true, undated, wakeAt })
    assert.equal(summary.runs, selected.matches.length)
    assert.equal(summary.wakeAt, selected.wakeAt)
  }
  const missing = summarizeRuns(runs, 1, now + 1)
  assert.deepEqual([missing.runs, missing.tokens, missing.wakeAt], [1, undefined, now + 25])
  const single = (a) => summarizeRuns([{ attempt: a, source: { at: now } }], 1, now)
  const zero = meter(9, now, 0)
  assert.equal(single(zero).partial, false)
  assert.equal(single({ ...zero, status: 'working' }).partial, true)
  assert.equal(single({ ...zero, meter: { tokens: 0, timePartial: true } }).partial, true)
  const overflow = modelHistory(
    {
      tasks: [{ id: 't', attempts: [meter(1, now, Number.MAX_SAFE_INTEGER), meter(2, now, 1)] }],
      messages: [],
    },
    true,
  )
  assert.equal(summarizeRuns(overflow.runs, 0, now).tokens, null)
})
