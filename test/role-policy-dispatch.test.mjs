import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { projectDefaults } from '../server/project-defaults.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const model = (efforts, id = 'shared') => ({ id, name: id, efforts, defaultEffort: efforts?.[0] })
const worker = (id, fields) => ({ id, name: id, role: 'Developer', chat: [], ...fields })

// Existing preferences survive opting into a policy. Neither account's
// default effort nor the ordering of its catalog establishes the highest one.
function fixture(t, workers, unrestricted = []) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Managed', temporaryRepository(t), 'main')
  Object.assign(project, { workers, model: 'shared', effort: 'high', effortPolicy: 'medium' })
  db.save(project)
  if (unrestricted.length) {
    const other = makeProject('Unrestricted', temporaryRepository(t), 'main')
    db.save({ ...other, workers: unrestricted, model: 'shared', effort: 'low' })
  }
  function account(models) {
    return Object.assign(new EventEmitter(), {
      models,
      accountDefault: 'shared',
      online: true,
      signedIn: true,
      turns: [],
      async rpc(method, params) {
        if (method === 'thread/start') return { thread: { id: id(), status: { type: 'idle' } } }
        if (method === 'turn/start') {
          this.turns.push(params)
          return { turn: { id: id() } }
        }
        return {}
      },
    })
  }
  const main = account([model(['xhigh', 'medium', 'low', 'high'])])
  const work = account([model(['low', 'high', 'medium']), model(['low', 'xhigh', 'high'], 'compact')])
  const pool = new CodexPool([
    { id: 'default', name: 'Default', client: main },
    { id: 'work', name: 'Work', client: work },
  ])
  const c = new Coordinator(db, pool, undefined, {
    observeCheckout: () => ({ dirty: false, branch: 'main' }),
  })
  const p = c.projects.find((item) => item.id === project.id)
  const other = c.projects.find((item) => item !== p)
  const snapshot = (target = p) => c.snapshot().projects.find((item) => item.id === target.id)
  const saved = (target = p) => db.load().find((item) => item.id === target.id)
  async function act(type, fields, target = p) {
    const result = await c.action({ project: target.id, type, key: id(), ...fields })
    await flush()
    return result
  }
  const assign = (worker, target) => act('task', { worker, title: 'Check ' + worker }, target)
  return { c, p, other, main, work, snapshot, saved, act, assign }
}

function assertTurn(client, attempt, expected) {
  const turns = client.turns.filter((turn) => turn.clientUserMessageId === attempt.id)
  assert.equal(turns.length, 1)
  const [turn] = turns
  assert.deepEqual({ model: turn.model, effort: turn.effort }, expected)
  assert.deepEqual(attempt.settings, expected)
  assert.equal(turn.serviceTier, undefined)
  assert.equal(turn.accountId, undefined)
}

test('dispatch enforces roles on the exact account and model while preserving another project’s choices', async (t) => {
  const f = fixture(
    t,
    [
      worker('Lead', { lead: true, accountId: 'work', effort: 'low' }),
      worker('Low', { effort: 'low' }),
      worker('Extra', { effort: 'xhigh' }),
      worker('High', { effort: 'high' }),
      worker('Fallback', { accountId: 'work', model: 'compact', effort: 'xhigh' }),
    ],
    [worker('Free', { effort: 'xhigh' }), worker('Inherited')],
  )
  for (const w of f.p.workers) await f.assign(w.id)
  for (const w of f.other.workers) await f.assign(w.id, f.other)
  const efforts = {
    Lead: 'high',
    Low: 'medium',
    Extra: 'medium',
    High: 'high',
    Fallback: 'high',
    Free: 'xhigh',
    Inherited: 'low',
  }
  for (const project of [f.p, f.other]) {
    const saved = f.saved(project)
    for (const w of f.snapshot(project).workers) {
      const expected = { model: w.model || 'shared', effort: efforts[w.id] }
      assert.deepEqual(w.nextSettings, expected)
      assert.deepEqual(w.run.settings, expected)
      assert.equal(w.effortHold, undefined)
      const [attempt] = saved.tasks.find((task) => task.worker === w.id).attempts
      assert.equal(attempt.accountId ?? 'default', w.accountId ?? 'default')
      assertTurn(w.accountId === 'work' ? f.work : f.main, attempt, expected)
    }
  }
  assert.equal(f.main.turns.length, 5)
  assert.equal(f.work.turns.length, 2)
})

test('unknown or incompatible account catalogs hold both tasks and dedicated messages until compatible', async (t) => {
  const f = fixture(
    t,
    ['Review', 'Inbox'].map((name) => worker(name, { accountId: 'work', model: 'shared' })),
  )
  f.work.models = []
  await f.assign('Review')
  await f.act('message', { to: 'Inbox', kind: 'message', text: 'Check the build' })
  for (const models of [
    [],
    [model(['medium'], 'other')],
    [model(undefined)],
    [model([])],
    [model(['low', 'xhigh'])],
  ]) {
    f.work.models = models
    f.work.emit('ready')
    await flush()
    assert.equal(f.main.turns.length + f.work.turns.length, 0)
    const view = f.snapshot()
    for (const w of view.workers) {
      assert.ok(w.effortHold?.trim())
      assert.ok(!w.run)
    }
    assert.deepEqual(view.usage.roots, [])
    const { tasks, messages } = f.saved()
    assert.equal(tasks[0].status, 'queued')
    assert.equal(messages[0].state, 'sent')
    assert.equal(messages[0].attempt, undefined)
    for (const row of [tasks[0], messages[0]]) assert.equal(row.attempts?.length ?? 0, 0)
  }
  f.work.models = [model(['low', 'high'])]
  f.work.emit('ready')
  f.work.emit('ready')
  await flush()
  assert.equal(f.main.turns.length, 0)
  assert.equal(f.work.turns.length, 2)
  const view = f.snapshot()
  assert.equal(view.messages[0].state, 'received')
  for (const w of view.workers) assert.equal(w.effortHold, undefined)
  for (const row of [view.tasks[0], view.messages[0]]) {
    assert.equal(row.attempts.length, 1)
    assertTurn(f.work, row.attempts[0], { model: 'shared', effort: 'high' })
  }
})

test('High falls back to Medium only after the selected account has one unambiguous model', async (t) => {
  const f = fixture(t, [worker('Builder', { accountId: 'work', effort: 'high' })])
  await f.act('limits', { workerLimit: 0, expectedDefaults: projectDefaults(f.p), effortPolicy: 'high' })
  f.work.models = [model(['high']), model(['low', 'medium'])]
  await f.assign('Builder')
  assert.ok(f.snapshot().workers[0].effortHold)
  assert.equal(f.saved().tasks[0].status, 'queued')
  assert.equal(f.work.turns.length, 0)
  f.work.models = [model(['low', 'medium'])]
  f.work.emit('ready')
  await flush()
  assert.equal(f.main.turns.length, 0)
  assert.equal(f.work.turns.length, 1)
  assertTurn(f.work, f.saved().tasks[0].attempts[0], { model: 'shared', effort: 'medium' })
})

test('changing the policy rechecks held work without repeating a saved request', async (t) => {
  const f = fixture(t, [worker('Builder', { effort: 'low' })])
  f.main.models = [model(['low'])]
  await f.assign('Builder')
  const [held] = f.snapshot().workers
  assert.ok(held.effortHold)
  assert.equal(f.main.turns.length, 0)
  const request = { key: id(), workerLimit: 0, expectedDefaults: projectDefaults(f.p), effortPolicy: 'off' }
  await f.act('limits', request)
  await f.act('limits', request)
  assert.equal(f.main.turns.length, 1)
  const [available] = f.snapshot().workers
  assert.notEqual(available.missionVersion, held.missionVersion)
  assert.equal(available.effortHold, undefined)
  assertTurn(f.main, f.p.tasks[0].attempts[0], { model: 'shared', effort: 'low' })
})

test('only a real project limits action can set a role policy', async (t) => {
  const f = fixture(t, [worker('Builder')])
  await assert.rejects(
    f.act('task', { worker: 'Builder', title: 'Review', effortPolicy: 'off' }),
    /project settings/,
  )
  f.p.demo = true
  await assert.rejects(
    f.act('limits', { expectedDefaults: projectDefaults(f.p), workerLimit: 0, effortPolicy: 'high' }),
    /real project/,
  )
  assert.equal(f.main.turns.length, 0)
})

test('changing policy preserves the active turn and applies only to later starts', async (t) => {
  const f = fixture(t, [worker('Builder', { effort: 'low' })])
  const [w] = f.p.workers
  const change = (effortPolicy) =>
    f.act('limits', { workerLimit: 0, expectedDefaults: projectDefaults(f.p), effortPolicy })
  const finish = async () => {
    await f.c.finish(f.p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  await f.assign(w.id)
  const active = w.run.turn
  await f.assign(w.id)
  await change('high')
  assert.equal(f.saved().effortPolicy, 'high')
  assert.equal(f.main.turns.length, 1)
  const [projected] = f.snapshot().workers
  assert.equal(projected.run.turn, active)
  assert.equal(projected.run.settings.effort, 'medium')
  assert.equal(projected.nextSettings.effort, 'high')
  await finish()
  await change('off')
  assert.equal(w.run.settings.effort, 'high')
  assert.equal(f.snapshot().workers[0].nextSettings.effort, 'low')
  await finish()
  await f.assign(w.id)
  assert.equal(f.main.turns.length, 3)
  const saved = f.saved()
  assert.equal(saved.workers[0].effort, 'low')
  for (const [i, effort] of ['medium', 'high', 'low'].entries())
    assertTurn(f.main, saved.tasks[i].attempts[0], { model: 'shared', effort })
})

test('a catalog change during checkout observation cannot submit an unsupported turn', async (t) => {
  const f = fixture(t, [worker('Lead', { lead: true, effort: 'low' })])
  const checkout = Promise.withResolvers()
  f.c.observeCheckout = () => checkout.promise
  await f.assign('Lead')
  assert.ok(f.p.workers[0].run?.key)
  assert.equal(f.main.turns.length, 0)
  f.main.models = []
  checkout.resolve({ dirty: false, branch: 'main' })
  await flush()
  assert.equal(f.main.turns.length, 0)
  assert.equal(f.saved().tasks[0].status, 'queued')
  assert.deepEqual(f.snapshot().usage.roots, [])
  assert.ok(f.snapshot().workers[0].effortHold)
  f.main.models = [model(['medium', 'xhigh', 'low'])]
  f.main.emit('ready')
  await flush()
  assert.equal(f.main.turns.length, 1)
  assertTurn(f.main, f.saved().tasks[0].attempts[0], { model: 'shared', effort: 'xhigh' })
})

test('lead and worker models follow each account, preserve explicit overrides and stay project-local', async (t) => {
  const f = fixture(
    t,
    [
      worker('Lead', { lead: true, accountId: 'work' }),
      worker('Builder', { effort: 'xhigh' }),
      worker('Explicit', { model: 'shared', effort: 'high' }),
      worker('Waiting', { accountId: 'work' }),
    ],
    [worker('Elsewhere')],
  )
  f.main.models.push(model(['medium', 'xhigh'], 'builder'))
  const before = f.snapshot().workers
  const request = {
    key: id(),
    workerLimit: 0,
    expectedDefaults: projectDefaults(f.p),
    leadModel: 'compact',
    workerModel: 'builder',
  }
  await f.act('limits', request)
  await f.act('limits', request)
  const after = f.snapshot().workers
  assert.notEqual(after[0].missionVersion, before[0].missionVersion)
  assert.equal(after[2].missionVersion, before[2].missionVersion)
  assert.equal(f.saved().workerModel, 'builder')
  assert.equal(f.saved().leadModel, 'compact')
  for (const w of f.p.workers) await f.assign(w.id)
  await f.assign('Elsewhere', f.other)
  const [lead, builder, explicit, waiting] = f.saved().tasks
  assertTurn(f.work, lead.attempts[0], { model: 'compact', effort: 'xhigh' })
  assertTurn(f.main, builder.attempts[0], { model: 'builder', effort: 'medium' })
  assertTurn(f.main, explicit.attempts[0], { model: 'shared', effort: 'high' })
  assertTurn(f.main, f.saved(f.other).tasks[0].attempts[0], { model: 'shared', effort: 'low' })
  assert.equal(waiting.status, 'queued')
  assert.match(after[3].effortHold, /role model/)
  assert.equal(after[3].nextSettings.model, 'builder')
  assert.equal(f.work.turns.length, 1)
  assert.equal(f.main.turns.length, 3)
  await f.act('limits', { workerLimit: 0, expectedDefaults: projectDefaults(f.p), workerModel: '' })
  assertTurn(f.work, f.saved().tasks[3].attempts[0], { model: 'shared', effort: 'medium' })
  const view = f.snapshot().workers
  assert.deepEqual(view[1].run.settings, { model: 'builder', effort: 'medium' })
  assert.deepEqual(view[1].nextSettings, { model: 'shared', effort: 'medium' })
  assert.equal(view[0].nextSettings.model, 'compact')
})

test('losing the role model mid-dispatch holds work despite a valid project fallback', async (t) => {
  const f = fixture(t, [worker('QA', { accountId: 'work' })])
  await f.act('limits', { workerLimit: 0, expectedDefaults: projectDefaults(f.p), workerModel: 'compact' })
  const checkout = Promise.withResolvers()
  f.c.observeCheckout = () => checkout.promise
  await f.assign('QA')
  assert.ok(f.p.workers[0].run?.key)
  f.work.models.pop()
  checkout.resolve({ dirty: false, branch: 'main' })
  await flush()
  assert.deepEqual(f.snapshot().usage.roots, [])
  assert.equal(f.saved().tasks[0].status, 'queued')
  assert.match(f.snapshot().workers[0].effortHold, /role model/)
  f.work.models.push(model(['xhigh', 'low'], 'compact'))
  f.work.emit('ready')
  await flush()
  assert.match(f.snapshot().workers[0].effortHold, /Medium or High/)
  assert.equal(f.work.turns.length + f.main.turns.length, 0)
  f.work.models[1] = model(['high', 'xhigh'], 'compact')
  f.work.emit('ready')
  await flush()
  assert.equal(f.work.turns.length, 1)
  assertTurn(f.work, f.saved().tasks[0].attempts[0], { model: 'compact', effort: 'high' })
})
