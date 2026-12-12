import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

const source = await readFile(new URL('../src/usage/modelHistory.ts', import.meta.url), 'utf8')
const { modelHistory } = await import(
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
