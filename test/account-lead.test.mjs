import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { automaticLeadModels } from '../server/providers/subagents.mjs'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function provider(model, effort) {
  const calls = []
  const answers = new Map()
  return Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    accountDefault: model,
    models: [{ id: model, efforts: [effort], defaultEffort: effort }],
    answers,
    send: ({ id, error }) => answers.set(id, { success: !error }),
    sent: (method) => calls.filter((x) => x.method === method).map((x) => x.params),
    answer: (key, result) => answers.set(key, result),
    async rpc(method, params) {
      calls.push({ method, params })
      if (method === 'thread/start' || method === 'thread/resume')
        return { thread: { id: params.threadId ?? id(), status: { type: 'idle' } } }
      if (method === 'turn/start') return { turn: { id: id() } }
      if (method === 'thread/name/set') return {}
      throw new Error('Unexpected method ' + method)
    },
  })
}

function connect(db) {
  const primary = provider('Primary', 'low')
  const studio = provider('Studio', 'high')
  const spare = provider('Spare', 'medium')
  const pool = new CodexPool([
    { id: 'default', client: primary },
    { id: 'studio', client: studio },
    { id: 'spare', client: spare },
  ])
  const c = new Coordinator(db, pool, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  const [p] = c.projects
  async function act(type, data) {
    const result = await c.action({ type, key: id(), project: p.id, ...data })
    await flush()
    return result
  }
  return { c, p, act, primary, studio, spare, pool }
}

async function fixture(t, configure = () => ({})) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Delegation', temporaryRepository(t), 'main')
  Object.assign(seed, { model: 'Primary', effort: 'low', workerLimit: 4 })
  db.save(seed)
  const f = connect(db)
  const lead = await f.act('worker', { name: 'Lead', role: 'Plan', lead: true, accountId: 'studio' })
  const reviewer = await f.act('worker', { name: 'Reviewer', role: 'Test' })
  const parent = await f.act('task', { worker: lead, title: 'Coordinate the API release', ...configure(f) })
  const [{ threadId }] = f.studio.sent('turn/start')
  const turnId = f.p.workers[0].run.turn
  async function delegate(args, callId = id()) {
    const key = id()
    f.studio.emit('request', {
      id: key,
      method: 'item/tool/call',
      params: { threadId, turnId, tool: 'relay_delegate', arguments: args, callId },
    })
    await flush()
    for (let i = 0; i < 50 && !f.studio.answers.has(key); i++)
      await new Promise((done) => setTimeout(done, 5))
    return f.studio.answers.get(key)
  }
  return { ...f, db, delegate, parent, reviewer }
}

const build = { to: 'Builder', goal: 'Implement the API', role: 'Engineer' }
const review = { to: 'Reviewer', goal: 'Review the schema' }

test('automatic model defaults require a private valid settings file', (t) => {
  const home = temporaryRepository(t)
  const file = join(home, '.relay', 'subagent-defaults.json')
  assert.deepEqual(automaticLeadModels(home), [])
  mkdirSync(join(home, '.relay'), { mode: 0o700 })
  writeFileSync(file, 'invalid', { mode: 0o600 })
  assert.deepEqual(automaticLeadModels(home), [])
  writeFileSync(file, JSON.stringify({ automaticLeadModels: ['gpt-6.3-astra'] }))
  assert.deepEqual(automaticLeadModels(home), ['gpt-6.3-astra'])
  chmodSync(file, 0o644)
  assert.deepEqual(automaticLeadModels(home), [])
})

test('a lead shares its account with a new worker while existing recipients keep their own', async (t) => {
  const { p, pool, primary, studio, spare, db, delegate, parent, reviewer } = await fixture(t)
  const callId = id()
  const result = await delegate(build, callId)
  assert.equal(result.success, true)
  assert.deepEqual(await delegate(build, callId), result)
  assert.equal((await delegate({ ...build, accountId: 'spare' }, callId)).success, false)
  assert.equal((await delegate(review)).success, true)
  assert.equal(p.workers.length, 3)
  const [, existing, child] = p.workers
  assert.equal(existing.id, reviewer)
  assert.equal(existing.accountId ?? 'default', 'default')
  assert.equal(pool.accountOf(existing.codex), 'default')
  assert.equal(child.accountId, 'studio')
  assert.equal(pool.accountOf(child.codex), 'studio')
  const delegated = p.tasks.filter((task) => task.parent === parent)
  assert.deepEqual(
    delegated.map((task) => task.worker),
    [child.id, reviewer],
  )
  assert.equal(delegated[0].attempts[0].accountId, 'studio')
  assert.equal(delegated[1].attempts[0].accountId ?? 'default', 'default')
  const settings = ({ input, model, effort }) => [input[0].text, model, effort]
  assert.deepEqual(primary.sent('turn/start').map(settings), [[review.goal, 'Primary', 'low']])
  const turns = studio.sent('turn/start')
  assert.equal(turns.length, 2)
  assert.deepEqual(settings(turns[1]), [build.goal, 'Studio', 'high'])
  assert.equal(studio.sent('thread/start')[1].model, 'Studio')
  assert.deepEqual(spare.sent('thread/start'), [])

  studio.emit('event', {
    method: 'turn/completed',
    params: { threadId: turns[1].threadId, turn: { id: child.run.turn, status: 'completed' } },
  })
  await flush()
  const cold = connect(db)
  assert.equal(cold.p.workers[2].accountId, 'studio')
  await cold.act('task', { worker: child.id, title: 'Check compatibility' })
  assert.deepEqual(
    cold.studio.sent('thread/resume').map((r) => r.threadId),
    [turns[1].threadId],
  )
  assert.deepEqual(cold.studio.sent('turn/start').map(settings), [['Check compatibility', 'Studio', 'high']])
  assert.deepEqual(cold.primary.sent('turn/start'), [])
  assert.deepEqual(cold.spare.sent('turn/start'), [])
})

test('delegation tools cannot select a third account or replace an existing binding', async (t) => {
  const { p, db, primary, studio, spare, delegate } = await fixture(t)
  for (const request of [build, review]) {
    const result = await delegate({ ...request, accountId: 'spare' })
    assert.equal(result.success, false)
    assert.match(result.contentItems[0].text, /Unknown relay_delegate field/)
  }
  assert.equal(p.tasks.length, 1)
  assert.deepEqual(
    db.load()[0].workers.map((w) => w.accountId ?? 'default'),
    ['studio', 'default'],
  )
  assert.equal(studio.sent('thread/start').length, 1)
  assert.deepEqual(primary.sent('thread/start'), [])
  assert.deepEqual(spare.sent('thread/start'), [])
})

test('a selected route creates a Codex worker with the approved account and model, only for a new name', async (t) => {
  let route
  const { p, delegate, spare, primary, studio } = await fixture(t, ({ c }) => {
    route = c.snapshot().subagentAccounts.find((a) => a.account === 'spare').choices[0].key
    return { subagentKeys: [route] }
  })
  assert.ok(JSON.stringify(studio.sent('turn/start')).includes(route))
  assert.equal((await delegate({ ...review, route })).success, false)
  assert.equal((await delegate({ ...build, route: 'unknown' })).success, false)
  assert.equal((await delegate({ ...build, route })).success, true)
  assert.equal(p.workers.at(-1).accountId, 'spare')
  assert.equal(spare.sent('turn/start')[0].model, 'Spare')
  assert.equal(primary.sent('turn/start').length, 0)
})

function google(c) {
  c.subagents.google.push({
    profile: { accountId: 'studio-google' },
    state: 'Ready',
    models: [{ id: 'gemini-helium', name: 'Helium', efforts: ['low', 'high'] }],
  })
  return c.snapshot().subagentAccounts.at(-1).choices
}

test('one approved Google call counts against the lead limit, replays once, and cannot select another level', async (t) => {
  let low,
    high,
    answers = 0
  const { p, delegate, db, c, parent } = await fixture(t, ({ c }) => {
    ;[low, high] = google(c)
    return { subagentKeys: [low.key], delegation: { mode: 'project', limit: 1 } }
  })
  c.subagents.answer = async (route, prompt, job, confirm) => {
    confirm()
    answers++
    assert.equal(route.model, low.model)
    assert.equal(route.effort, 'low')
    assert.equal(prompt.includes('Coordinate the API release'), false)
    return 'Checked.'
  }
  const args = { ...build, route: low.key }
  for (const bad of [
    { route: high.key },
    { files: 'app.ts' },
    { context: 'token="sensitive-example-value"' },
    { accountId: 'default' },
  ])
    assert.equal((await delegate({ ...args, ...bad })).success, false)
  const key = id()
  const result = await delegate(args, key)
  assert.equal(result.success, true)
  assert.equal(JSON.parse(result.contentItems[0].text).answer, 'Checked.')
  assert.deepEqual(await delegate(args, key), result)
  assert.equal((await delegate({ ...args, to: 'Second' })).success, false)
  assert.equal((await delegate(review)).success, false)
  assert.equal(answers, 1)
  assert.equal(p.usage.roots['task:' + parent].total, 2)
  assert.equal(db.load()[0].tasks[0].subagents[0].result, 'Checked.')
  const cold = connect(db)
  google(cold.c)
  assert.deepEqual(cold.c.subagents.routes(cold.p.workers[0], cold.p.tasks[0]), [])
})

test('no external selection by default and no bypass of a lifetime ceiling, stop or changed model', async (t) => {
  for (const mode of ['unapproved', 'ceiling', 'removed', 'stop', 'stale']) {
    let route
    const { p, delegate, c } = await fixture(t, ({ c }) => {
      route = google(c)[0].key
      if (mode === 'unapproved') return {}
      return { subagentKeys: [route], ...(mode === 'ceiling' && { turnCeiling: 1 }) }
    })
    let calls = 0
    c.subagents.answer = async () => {
      calls++
      return 'unexpected'
    }
    if (mode === 'removed') c.subagents.google[0].models = []
    if (mode === 'stop') p.workers[0].run.stop = true
    if (mode === 'stale') p.tasks[0].title = 'Different brief'
    assert.equal((await delegate({ ...build, route })).success, false, mode)
    assert.equal(calls, 0)
  }
})

test('a running text call uses a workspace slot, survives duplicate requests and interrupts on cold start', async (t) => {
  let route
  const { c, p, delegate, db } = await fixture(t, ({ c }) => {
    route = google(c)[0]
    return { subagentKeys: [route.key] }
  })
  let calls = 0
  const gate = Promise.withResolvers()
  c.subagents.answer = async (_route, _prompt, _job, confirm) => {
    confirm()
    calls++
    return gate.promise
  }
  const key = id()
  const run = delegate({ ...build, route: route.key }, key)
  await flush()
  assert.equal(c.snapshot().workspaceCapacity.occupied, 2)
  const retry = delegate({ ...build, route: route.key }, key)
  const copy = new Store(':memory:')
  t.after(() => copy.close())
  copy.save(db.load()[0])
  const cold = connect(copy)
  assert.equal(cold.p.tasks[0].subagents[0].status, 'interrupted')
  gate.resolve('Approval received')
  const [first, second] = await Promise.all([run, retry])
  assert.equal(first.success, true)
  assert.deepEqual(first, second)
  assert.equal(calls, 1)
  assert.equal(c.snapshot().workspaceCapacity.occupied, 1)
  assert.equal(p.tasks[0].subagents.length, 1)
})

test('a lead can choose across a large login catalog while stale, offline and duplicate keys fail closed', async (t) => {
  let route
  const { c, p, spare, delegate, studio } = await fixture(t, ({ c, spare }) => {
    spare.models = Array.from({ length: 90 }, (_, i) => ({
      id: 'Worker-' + i,
      efforts: ['medium'],
      defaultEffort: 'medium',
    }))
    for (let n = 0; n < 10; n++)
      c.subagents.google.push({
        profile: { accountId: 'google-' + n },
        state: 'Ready',
        models: Array.from({ length: 5 }, (_, i) => ({
          id: 'gemini-' + i,
          efforts: ['low', 'medium', 'high', 'max'],
        })),
      })
    const accounts = c.snapshot().subagentAccounts
    route = accounts.find((a) => a.account === 'spare').choices.at(-1)
    return { subagentKeys: accounts.flatMap((a) => a.choices.map((r) => r.key)) }
  })
  const grant = p.tasks[0].subagentGrant.routes
  assert.equal(grant.length, 292)
  assert.ok(JSON.stringify(studio.sent('turn/start')).includes(route.key))
  assert.throws(() => c.subagents.resolve(['missing']))
  spare.accountChanged = true
  assert.equal((await delegate({ ...build, route: route.key })).success, false)
  spare.accountChanged = false
  spare.models.push(spare.models.at(-1))
  assert.throws(() => c.subagents.resolve([route.key]))
  spare.models.pop()
  const changed = c.subagents.google[0]
  const key = grant.find((a) => a.account === 'google-0').key
  changed.generation = id()
  assert.equal((await delegate({ ...build, route: key })).success, false)
  assert.equal((await delegate({ ...build, route: route.key })).success, true)
  assert.equal(spare.sent('turn/start')[0].model, 'Worker-89')
})
