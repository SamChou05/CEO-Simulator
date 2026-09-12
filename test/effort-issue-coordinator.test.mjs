import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { projectDefaults } from '../server/project-defaults.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const catalog = (...efforts) => [{ id: 'shared', name: 'Shared', efforts, defaultEffort: efforts[0] }]
const alerts = (project) => project.issues.filter((issue) => issue.kind === 'effort')

function fixture(t, names) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Managed', temporaryRepository(t), 'main')
  project.workers = names.map((name) => ({ id: name, name, role: 'Developer', chat: [] }))
  db.save({ ...project, model: 'shared', effort: 'low', effortPolicy: 'medium' })
  const turns = []
  function start() {
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      models: catalog('low', 'xhigh'),
      accountDefault: 'shared',
      async rpc(method, params) {
        if (method === 'thread/start') return { thread: { id: id(), status: { type: 'idle' } } }
        if (method === 'turn/start') {
          turns.push(params)
          return { turn: { id: id() } }
        }
        return {}
      },
    })
    const c = new Coordinator(db, client, undefined, {
      observeCheckout: () => ({ dirty: false, branch: 'main' }),
    })
    const act = async (type, fields) => {
      await c.action({ project: project.id, key: id(), type, ...fields })
      await flush()
    }
    const refreshModels = async (models) => {
      client.models = models
      client.emit('ready')
      await flush()
    }
    return {
      act,
      assign: (worker, title, deps = []) => act('task', { worker, title, deps }),
      view: () => c.snapshot().projects[0],
      state: () => c.projects[0],
      fail: async (worker) => {
        const p = c.projects[0]
        const w = p.workers.find((item) => item.id === worker)
        await c.finish(p, w, { id: w.run.turn, status: 'failed' })
        await flush()
      },
      saved: () => db.load()[0],
      refreshModels,
      refresh: (...efforts) => refreshModels(catalog(...efforts)),
      restart: start,
      turns,
    }
  }
  return start()
}

test('appointing a new lead wakes the previous lead under the worker model', async (t) => {
  const f = fixture(t, ['Build'])
  const [leadModel] = catalog('high')
  await f.refreshModels([...catalog('high'), { ...leadModel, id: 'captain' }])
  await f.act('editWorker', { id: 'Build', name: 'Build', role: 'Developer', lead: true })
  await f.act('limits', {
    workerLimit: 0,
    expectedDefaults: projectDefaults(f.saved()),
    leadModel: 'captain',
  })
  // The agent's role model vanishes. The usual worker model is still available.
  await f.refresh('high')
  await f.assign('Build', 'Compile')
  assert.equal(alerts(f.view()).length, 1)
  assert.equal(f.turns.length, 0)
  await f.act('worker', { name: 'Captain', role: 'Owner', lead: true })
  assert.equal(f.turns.length, 1)
  assert.equal(f.turns[0].effort, 'high')
  assert.equal(f.view().workers[0].run.task, f.view().tasks[0].id)
})

test('one transient effort issue per held worker identifies the dispatch head across restart', async (t) => {
  const f = fixture(t, ['Build', 'Review'])
  await f.assign('Build', 'Compile')
  const first = f.view().tasks[0].id
  await f.assign('Build', 'Package')
  await f.assign('Review', 'Review later')
  const previous = alerts(f.view()).find((issue) => issue.worker === 'Review')
  await f.act('message', { to: 'Review', kind: 'message', text: 'Read this first' })
  const view = f.view()
  const issues = alerts(view)
  assert.equal(issues.length, 2)
  assert.equal(new Set(issues.map((issue) => issue.id)).size, 2)
  for (const worker of view.workers) {
    assert.ok(!worker.run)
    assert.ok(worker.effortHold)
    const issue = issues.find((item) => item.worker === worker.id)
    assert.ok(issue?.id.trim())
    assert.ok(issue.title.trim())
    assert.equal(issue.reason, worker.effortHold)
    assert.ok(Number.isFinite(issue.at))
    assert.ok(!issue.closed)
    if (worker.id === 'Build') assert.equal(issue.task, first)
    else {
      assert.equal(issue.id, previous.id)
      assert.equal(issue.message, view.messages[0].id)
      assert.equal(issue.task, undefined)
    }
  }
  const ids = (p) => Object.fromEntries(alerts(p).map((issue) => [issue.worker, issue.id]))
  assert.deepEqual(ids(f.view()), ids(view))
  assert.deepEqual(alerts(f.state()), [])
  assert.deepEqual(alerts(f.saved()), [])
  const restarted = f.restart()
  await restarted.refresh('low', 'xhigh')
  assert.deepEqual(ids(restarted.view()), ids(view))
  assert.deepEqual(alerts(restarted.saved()), [])
  assert.equal(f.turns.length, 0)

  await restarted.refresh('low', 'high')
  assert.equal(f.turns.length, 2)
  assert.deepEqual(alerts(restarted.view()), [])
  await restarted.refresh('low', 'high')
  const resumed = restarted.view()
  assert.deepEqual(alerts(resumed), [])
  assert.equal(f.turns.length, 2)
  assert.equal(resumed.workers.find((w) => w.id === 'Build').run.task, first)
  assert.ok(resumed.tasks.filter((task) => task.id !== first).every((task) => task.status === 'queued'))
  assert.equal(resumed.messages[0].state, 'received')
  assert.deepEqual(
    f.turns.map((turn) => turn.effort),
    ['high', 'high'],
  )
})

test('idle, paused, dependent and running workers have no effort issue until otherwise ready', async (t) => {
  const f = fixture(t, ['Idle', 'Paused', 'Dependent', 'Running'])
  await f.refresh('medium')
  await f.assign('Running', 'First')
  await f.assign('Running', 'Next')
  await f.assign('Dependent', 'Wait for first', [f.view().tasks[0].id])
  await f.act('pauseWorker', { worker: 'Paused', paused: true, expectedRevision: 0 })
  await f.assign('Paused', 'Paused work')
  await f.refresh('low')
  const view = f.view()
  assert.ok(view.workers.every((w) => w.effortHold))
  assert.ok(view.workers.find((w) => w.id === 'Running').run?.turn)
  assert.equal(view.tasks.find((task) => task.worker === 'Dependent').status, 'waiting')
  assert.deepEqual(alerts(view), [])
  await f.act('pause', { paused: true })
  await f.act('pauseWorker', { worker: 'Paused', paused: false, expectedRevision: 1 })
  assert.deepEqual(alerts(f.view()), [])
  await f.act('pause', { paused: false })
  assert.deepEqual(
    alerts(f.view()).map((issue) => issue.worker),
    ['Paused'],
  )
  assert.equal(f.turns.length, 1)
})

test('a deferred note and an unresolved delivery failure do not create extra effort requests', async (t) => {
  const f = fixture(t, ['Later', 'Retry'])
  await f.act('message', { to: 'Later', kind: 'message', text: 'Read later', defer: true })
  assert.deepEqual(alerts(f.view()), [])
  await f.refresh('medium')
  await f.act('message', { to: 'Retry', kind: 'message', text: 'Review now' })
  const message = f.view().messages.find((item) => item.to === 'Retry')
  await f.assign('Retry', 'Next task')
  await f.refresh('low')
  await f.fail('Retry')
  const open = f.view().issues.filter((issue) => !issue.closed)
  assert.equal(open.length, 1)
  assert.notEqual(open[0].kind, 'effort')
  assert.equal(open[0].message, message.id)
  const request = { key: id(), id: open[0].id, answer: 'Resume' }
  await f.act('resolve', request)
  await f.act('resolve', request)
  assert.deepEqual(
    alerts(f.view()).map((issue) => issue.message),
    [message.id],
  )
  assert.equal(f.turns.length, 1)
})

test('disabling the policy clears the issue and dispatches the held task once', async (t) => {
  const f = fixture(t, ['Build'])
  await f.assign('Build', 'Compile')
  assert.equal(alerts(f.view()).length, 1)
  assert.equal(f.turns.length, 0)
  const request = {
    key: id(),
    workerLimit: 0,
    expectedDefaults: projectDefaults(f.saved()),
    effortPolicy: 'off',
  }
  await f.act('limits', request)
  assert.deepEqual(alerts(f.view()), [])
  assert.equal(f.turns.length, 1)
  await f.act('limits', request)
  assert.equal(f.turns.length, 1)
  assert.equal(f.turns[0].effort, 'low')
  assert.equal(f.saved().tasks[0].attempts.length, 1)
})
