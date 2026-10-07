import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { goalUsage } from '../src/usage/goalUsage.mjs'

const run = (id, tokens, extra = {}) => ({
  id,
  worker: 'A',
  turn: 't-' + id,
  status: 'completed',
  meter: { tokens },
  ...extra,
})
const ledger = (total) => ({ roots: [{ root: 'task:goal', total, turns: 1, peer: 0 }] })

test('real snapshot attributes a child question and its resumed answer exactly once', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const seed = makeProject('Usage', '/fixture', 'main')
  seed.workers = ['Lead', 'Dev', 'QA'].map((name) => ({
    id: name,
    name,
    role: name,
    lead: name === 'Lead',
    codex: name,
    chat: [],
  }))
  store.save(seed)
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    rpc: async (method) => (method === 'turn/start' ? { turn: { id: id() } } : {}),
  })
  const c = new Coordinator(store, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects
  const [lead, dev, qa] = p.workers
  const action = async (type, fields) => {
    const out = await c.action({ type, project: p.id, key: id(), ...fields })
    await flush()
    return out
  }
  const totals = new Map()
  const finish = async (w, amount) => {
    const total = (totals.get(w) ?? 0) + amount
    totals.set(w, total)
    const packet = {
      method: 'thread/tokenUsage/updated',
      params: {
        threadId: w.codex,
        turnId: w.run.turn,
        tokenUsage: { total: { totalTokens: total }, last: { totalTokens: amount } },
      },
    }
    client.emit('event', packet)
    client.emit('event', packet)
    w.run.output = 'Reviewed'
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  await action('usageLimits', { concurrent: 1, turns: 0, peer: 0 })
  await action('task', { worker: qa.id, title: 'Review' })
  await finish(qa, 800)
  const goal = await action('task', { worker: lead.id, title: 'Review' })
  c.agent(p, lead, 'relay_delegate', { to: dev.id, goal: 'Implement' })
  await finish(lead, 10)
  const child = dev.run.task
  c.agent(p, dev, 'relay_send', { kind: 'question', to: qa.id, text: 'OK?' })
  await finish(dev, 11)
  await finish(qa, 12)
  assert.equal(dev.run.task, child)
  await finish(dev, 13)
  await finish(lead, 14)
  const project = c.snapshot().projects[0]
  const summary = goalUsage(project, goal)
  assert.deepEqual(goalUsage(project, child), summary)
  assert.equal(summary.root, 'task:' + goal)
  assert.equal(summary.tokens, 60)
  assert.equal(summary.confirmed, 5)
  assert.equal(summary.starts, 5)
  assert.equal(summary.reported, 5)
  assert.equal(summary.partial, false)
  assert.deepEqual(
    summary.rows.filter((x) => x.kind === 'message').map((x) => x.tokens),
    [12],
  )
  assert.equal(project.messages.length, 2)
  assert.equal(goalUsage(store.load()[0], goal).tokens, 60)
})

test('only ownership and charge lineage count, even with equal task/message IDs and nested delegation', () => {
  const p = {
    tasks: [
      {
        id: 'goal',
        deps: ['other'],
        attempts: [run('lead', 10, { deliveries: ['reply', 'reply-2'], deferred: ['later'] })],
      },
      { id: 'child', parent: 'goal', attempts: [run('worker', 11)] },
      { id: 'grandchild', parent: 'child', attempts: [run('nested', 12)] },
      { id: 'other', title: 'goal', attempts: [run('unrelated', 500)] },
    ],
    messages: [
      { id: 'goal', task: 'other', usageRoot: 'task:goal', attempts: [run('mission-question', 13)] },
      { id: 'question', kind: 'question', task: 'grandchild', attempts: [run('ask', 14)] },
      { id: 'delivery', replyTo: 'question', task: 'other', attempts: [run('peer', 15)] },
      { id: 'resumed', resume: 'child', task: 'other', attempts: [run('resumption', 16)] },
      { id: 'reply', replyTo: 'question', attempt: 'lead' },
      { id: 'reply-2', usageRoot: 'task:goal', attempt: 'lead' },
      { id: 'later', defer: true, task: 'goal', attempt: 'lead' },
      { id: 'independent', usageRoot: 'message:goal', task: 'goal', attempts: [run('standalone', 999)] },
      { id: 'other-question', task: 'other' },
      { id: 'other-reply', task: 'goal', replyTo: 'other-question', attempts: [run('different', 888)] },
    ],
    usage: ledger(7),
  }
  const before = structuredClone(p)
  const result = goalUsage(p, 'grandchild')
  assert.equal(result.tokens, 91)
  assert.equal(result.confirmed, 7)
  assert.equal(result.partial, false)
  assert.deepEqual(
    result.rows.map((r) => r.attempt.id),
    ['lead', 'worker', 'nested', 'mission-question', 'ask', 'peer', 'resumption'],
  )
  assert.deepEqual(p, before)
})

test('original cross-account retry provenance, nested categories and incomplete observations survive renewal', () => {
  const breakdown = { inputTokens: 7, cachedInputTokens: 4, outputTokens: 3, reasoningTokens: 2 }
  const p = {
    workers: [
      { id: 'A', codex: 'old' },
      { id: 'B', accountId: 'studio' },
    ],
    tasks: [
      {
        id: 'goal',
        worker: 'B',
        attempts: [
          run('old', 10, {
            turn: 'same',
            settings: {},
            meter: { tokens: 10, breakdown },
            status: 'interrupted',
          }),
          run('lost', 900, { turn: undefined, worker: 'B', accountId: 'studio' }),
          run('new', 20, {
            turn: 'same',
            worker: 'B',
            accountId: 'studio',
            meter: { tokens: 20, breakdown },
          }),
        ],
      },
    ],
    usage: { ...ledger(3), workers: [{ worker: 'B', tokens: 12345 }] },
  }
  const result = goalUsage(p, 'goal')
  assert.deepEqual(
    result.rows.map((r) => [r.number, r.attempt.worker, r.accountId, r.implicit, r.tokens, r.partial]),
    [
      [1, 'A', 'default', true, 10, true],
      [2, 'B', 'studio', false, undefined, true],
      [3, 'B', 'studio', false, 20, false],
    ],
  )
  assert.equal(result.tokens, 30)
  assert.equal(result.partial, true)
  assert.equal(result.confirmed, 2)
  assert.equal(result.reported, 2)
  assert.equal(result.unconfirmed, 1)
  assert.equal(result.starts, 3)
  assert.deepEqual(result.breakdown, {
    inputTokens: 14,
    cachedInputTokens: 8,
    outputTokens: 6,
    reasoningTokens: 4,
  })
})

test('every native turn claimant must have a verified, distinct original account, even outside the goal', () => {
  const a = run('a', 11, { turn: 'native' })
  const b = run('b', 12, { turn: 'native', worker: 'B', accountId: 'studio' })
  const workers = [{ id: 'A' }, { id: 'B', accountId: 'studio' }]
  const p = {
    workers,
    tasks: [{ id: 'goal', worker: 'B', attempts: [a, run('ok', 4)] }],
    messages: [{ id: 'm', task: 'goal', attempts: [b] }],
    usage: ledger(3),
  }
  const verified = goalUsage(p, 'goal')
  assert.deepEqual([verified.confirmed, verified.tokens, verified.partial], [3, 27, false])
  const unsafe = [
    {
      ...p,
      workers: [{ id: 'A' }, { id: 'B' }],
      messages: [{ id: 'm', task: 'goal', attempts: [{ ...b, accountId: undefined }] }],
    },
    { ...p, workers: workers.slice(1) },
    { ...p, workers: [...workers, workers[0]] },
    { ...p, workers: [workers[0], { id: 'B', accountId: 'elsewhere' }] },
    {
      ...p,
      messages: [...p.messages, { id: 'unrelated', attempts: [run('rogue', 90, { turn: 'native' })] }],
    },
    { ...p, messages: [...p.messages, { id: 'unrelated', attempts: [run('b', 90, { turn: 'different' })] }] },
  ]
  for (const project of unsafe) {
    const result = goalUsage(project, 'goal')
    assert.deepEqual([result.confirmed, result.tokens, result.ambiguous, result.partial], [1, 4, 2, true])
  }
})

test('missing history or ledger, unconfirmed starts and invalid counters remain partial; reported zero survives', () => {
  const read = (attempts, total = attempts.length) =>
    goalUsage({ tasks: [{ id: 'goal', attempts }], usage: ledger(total) }, 'goal')
  const zero = run('measured', 0)
  const legacy = { tasks: [{ id: 'goal', parent: '', attempts: [zero] }], usage: ledger(1) }
  assert.equal(goalUsage(legacy, 'goal').tokens, 0)
  assert.deepEqual([read([zero]).tokens, read([zero]).partial], [0, false])
  for (const tokens of [undefined, null, -1, 1.5, Infinity, NaN, '2', Number.MAX_SAFE_INTEGER + 1]) {
    const bad = run('bad', tokens)
    const result = read([bad, zero])
    assert.equal(result.partial, true)
    assert.equal(result.tokens, 0)
    assert.equal(result.reported, 1)
    assert.equal(read([bad]).tokens, undefined)
  }
  assert.equal(read([run('max', Number.MAX_SAFE_INTEGER), run('extra', 1)]).tokens, undefined)
  for (const meter of [
    { tokens: 7, timePartial: true },
    { tokens: 7, partial: true },
    { tokens: 7, breakdown: { inputTokens: 5, outputTokens: 2, cachedInputTokens: 6, reasoningTokens: 0 } },
    { tokens: 7, breakdown: null },
  ]) {
    const r = read([run('partial', 0, { meter })])
    assert.equal(r.tokens, 7)
    assert.equal(r.partial, true)
    assert.equal(r.breakdown, undefined)
  }
  assert.equal(read([run('active', 12, { status: 'working' })]).partial, true)
  assert.equal(read([run('lost', 12, { turn: undefined })]).tokens, undefined)
  assert.equal(read([zero], 2).partial, true)
  const old = { tasks: [{ id: 'goal', status: 'completed' }] }
  assert.equal(goalUsage(old, 'goal').tokens, undefined)
  old.tasks.push({ id: 'new', parent: 'goal', attempts: [zero] })
  assert.equal(goalUsage(old, 'goal').partial, true)
  assert.equal(goalUsage({ ...old, usage: ledger(1) }, 'goal').partial, true)
  assert.equal(goalUsage({ tasks: [{ id: 'goal', attempts: [zero] }] }, 'goal').partial, true)
})

test('ambiguous roots are unavailable; duplicate branches and conflicting attempts are excluded', () => {
  const root = { id: 'goal', attempts: [run('one', 5), run('shared', 80)] }
  const duplicate = { id: 'child', parent: 'goal', attempts: [run('bad', 90)] }
  const p = {
    tasks: [
      root,
      duplicate,
      { id: 'child' },
      { id: 'descendant', parent: 'child', attempts: [run('bad2', 80)] },
    ],
    messages: [
      { id: 'fork', task: 'goal', attempts: [run('forked', 100)] },
      { id: 'fork' },
      { id: 'answer', replyTo: 'fork', attempts: [run('response', 90)] },
      { id: 'other', attempts: [run('shared', 111)] },
    ],
    usage: ledger(6),
  }
  const result = goalUsage(p, 'goal')
  assert.equal(result.tokens, 5)
  assert.equal(result.ambiguous, 5)
  assert.equal(result.partial, true)
  assert.equal(goalUsage(p, 'child'), undefined)
  assert.equal(goalUsage(p, 'unknown'), undefined)
  assert.equal(goalUsage({ ...p, demo: true }, 'goal'), undefined)
  assert.equal(goalUsage({ tasks: [{ id: 'goal', parent: 'child' }, duplicate] }, 'goal'), undefined)
  assert.equal(goalUsage({ tasks: [{ id: 'goal', parent: 'missing' }] }, 'goal'), undefined)
})
