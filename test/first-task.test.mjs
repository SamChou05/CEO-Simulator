import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { projectDefaults } from '../server/project-defaults.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function fixture(t, settings = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = {
    ...makeProject('First task', temporaryRepository(t), 'main'),
    model: 'alpha',
    effort: 'medium',
    defaultReview: true,
    workerLimit: 3,
    ...settings,
  }
  db.save(project)
  const request = {
    type: 'startFirstTask',
    key: id(),
    project: project.id,
    text: '  Explain the login flow  ',
    expectedDefaults: projectDefaults(project),
  }
  const calls = []
  function boot(online = false) {
    const client = Object.assign(new EventEmitter(), { online, signedIn: online })
    client.rpc = async (method, args) => {
      calls.push({ method, args, saved: db.load()[0], history: db.history(project) })
      if (method === 'thread/start') return { thread: { id: id() } }
      if (method === 'turn/start') return { turn: { id: id() } }
      return {}
    }
    return new Coordinator(db, client, undefined, {
      observeCheckout: () => ({ branch: 'main', dirty: false }),
    })
  }
  return { db, project, request, boot, calls }
}

test('two tabs get one agent, assignment and dispatch with both records committed before Codex', async (t) => {
  const { request, boot, calls } = fixture(t)
  const c = boot(true)
  const [first, retry, competitor, changed] = await Promise.allSettled([
    c.action(request),
    c.action({
      ...request,
      expectedDefaults: Object.fromEntries(Object.entries(request.expectedDefaults).reverse()),
    }),
    c.action({ ...request, key: id() }),
    c.action({ ...request, text: 'Change the login flow' }),
  ])
  assert.equal(first.status, 'fulfilled')
  assert.deepEqual(retry, first)
  assert.match(competitor.reason.message, /already exists/)
  assert.match(changed.reason.message, /different action/)
  const { worker, task } = first.value
  assert.equal(task, request.key)
  assert.notEqual(worker, task)
  await flush()
  const [{ method, saved, history }] = calls
  assert.equal(method, 'thread/start')
  assert.equal(saved.workers.length, 1)
  assert.equal(saved.tasks.length, 1)
  assert.deepEqual(saved.calls['action:' + task].result, first.value)
  assert.deepEqual(
    history.map((event) => [event.kind, event.worker, event.ref]),
    [
      ['task', worker, task],
      ['worker', worker, worker],
    ],
  )
  const [agent] = saved.workers
  assert.deepEqual([agent.id, agent.name, agent.role, agent.lead], [worker, 'Codex', 'Developer', false])
  assert.deepEqual([agent.model, agent.effort, agent.instructions], ['', '', ''])
  assert.equal(agent.cwd, undefined)
  const [job] = saved.tasks
  assert.equal(job.id, task)
  assert.equal(job.worker, worker)
  assert.equal(job.title, request.text.trim())
  assert.equal(job.expected, 'Complete the goal, verify the result and summarize changes.')
  assert.equal(job.review, true)
  assert.equal(job.delegation, undefined)
  const starts = calls.filter((call) => call.method === 'turn/start')
  assert.equal(starts.length, 1)
  const [{ args }] = starts
  assert.equal(args.input[0].text, job.title)
  assert.equal(args.cwd, saved.cwd)
  assert.equal(args.model, saved.model)
  assert.equal(args.effort, saved.effort)
  const [p] = c.projects
  await c.finish(p, p.workers[0], { status: 'completed' })
  assert.equal(p.issues[0].kind, 'review')
  assert.equal(p.issues[0].task, task)
})

for (const review of [true, false]) {
  test(
    'a first assignment can override review to ' + review + ' without changing project defaults',
    async (t) => {
      const { request, boot, db, calls } = fixture(t, { defaultReview: !review })
      const expected = '  Include a diagram.\nList the security assumptions.  '
      const action = { ...request, review, expected }
      const result = await boot().action(action)
      const [saved] = db.load()
      const [task] = saved.tasks
      assert.equal(saved.defaultReview, !review)
      assert.equal(task.review, review)
      assert.equal(task.expected, expected.trim())
      assert.equal(task.status, 'queued')
      assert.deepEqual(calls, [])

      const c = boot(true)
      assert.deepEqual(await c.action(action), result)
      for (const change of [{ expected: 'Report only the risks' }, { review: !review }])
        await assert.rejects(c.action({ ...action, ...change }), /different action/)
      c.client.emit('ready')
      await flush()
      const starts = calls.filter((call) => call.method === 'turn/start')
      assert.equal(starts.length, 1)
      const [{ args }] = starts
      assert.equal(args.input[0].text, request.text.trim())
      assert.ok(groupText(args.additionalContext).includes('Expected result: ' + expected.trim()))
      const [p] = c.projects
      await c.finish(p, p.workers[0], { status: 'completed' })
      assert.equal(p.tasks[0].status, review ? 'blocked' : 'completed')
      assert.deepEqual(
        p.issues.map((issue) => [issue.kind, issue.task]),
        review ? [['review', result.task]] : [],
      )
      assert.deepEqual(await c.action(action), result)
      assert.equal(p.tasks.length, 1)
      assert.equal(p.tasks[0].attempts.length, 1)
    },
  )
}

for (const mode of ['paused', 'offline']) {
  test('first prompt queues while ' + mode + ' and starts once after restart and release', async (t) => {
    const { request, boot, db, calls } = fixture(t, { paused: mode === 'paused', defaultReview: false })
    const result = await boot(mode === 'paused').action(request)
    assert.equal(db.load()[0].tasks[0].status, 'queued')
    const c = boot(true)
    assert.deepEqual(await c.action(request), result)
    assert.deepEqual(calls, [])
    c.client.emit('ready')
    if (mode === 'paused') {
      assert.deepEqual(calls, [])
      await c.action({
        type: 'pause',
        key: id(),
        project: request.project,
        paused: false,
        expectedRevision: 0,
      })
    }
    await flush()
    assert.deepEqual(await c.action(request), result)
    assert.equal(calls.filter((call) => call.method === 'turn/start').length, 1)
    const [p] = c.projects
    await c.finish(p, p.workers[0], { status: 'completed' })
    assert.equal(p.tasks[0].status, 'completed')
  })
}

test('a failed second history insertion leaves no worker, task, receipt or dispatch', async (t) => {
  const { db, request, boot, calls, project } = fixture(t)
  const c = boot(true)
  db.db.exec(`CREATE TEMP TRIGGER reject BEFORE INSERT ON history
    WHEN json_extract(NEW.event, '$.kind') = 'task'
    BEGIN SELECT RAISE(ABORT, 'assignment write failed'); END`)
  await assert.rejects(c.action(request), /assignment write failed/)
  db.db.exec('DROP TRIGGER reject')
  c.client.emit('ready')
  await flush()
  assert.deepEqual(c.projects[0], project)
  assert.deepEqual(db.load(), [project])
  assert.deepEqual(db.history(project), [])
  assert.deepEqual(calls, [])
  await c.action(request)
  await flush()
  assert.equal(calls.filter((call) => call.method === 'turn/start').length, 1)
})

test('a lost response replays only the original first prompt, even after a settings change', async (t) => {
  const { db, request, boot, calls } = fixture(t)
  const host = boot()
  host.changed = () => {
    throw new Error('Response lost after commit')
  }
  await assert.rejects(host.action(request), /after commit/)
  const [saved] = db.load()
  const c = boot()
  await c.action({
    type: 'limits',
    project: request.project,
    key: id(),
    workerLimit: 0,
    defaultReview: false,
  })
  const result = await c.action(request)
  assert.deepEqual(result, { worker: saved.workers[0].id, task: saved.tasks[0].id })
  assert.equal(saved.tasks[0].review, true)
  await assert.rejects(
    c.action({ ...request, expectedDefaults: projectDefaults(c.projects[0]) }),
    /different action/,
  )
  await assert.rejects(c.action({ ...request, type: 'chat', worker: result.worker }), /different action/)
  assert.equal(db.history(saved).filter((e) => e.kind === 'task').length, 1)
  assert.deepEqual(calls, [])
})

for (const mode of ['pair', 'lead']) {
  test(
    'first ' + mode + ' launch saves the complete queue once and replays after a lost response',
    async (t) => {
      const { db, request, boot, calls } = fixture(t, { workerLimit: 0, paused: true })
      const action = { ...request, mode, expected: '  Verify keyboard entry.  ' }
      const c = boot()
      c.changed = () => {
        throw new Error('Response lost after commit')
      }
      await assert.rejects(c.action(action), /after commit/)
      const recovered = boot(true)
      const [p] = recovered.projects
      const result = { worker: p.workers[0].id, task: request.key }
      assert.deepEqual(await recovered.action(action), result)
      await assert.rejects(recovered.action(request), /different action/)
      await assert.rejects(
        recovered.action({ ...action, mode: mode === 'lead' ? 'pair' : 'lead' }),
        /different action/,
      )
      await assert.rejects(recovered.action({ ...action, key: id() }), /already exists/)
      assert.equal(p.tasks[0].expected, action.expected.trim())
      assert.equal(p.tasks[0].id, request.key)
      assert.equal(p.tasks[0].worker, result.worker)
      assert.equal(p.tasks[0].status, 'queued')
      assert.ok(p.workers.every((w) => !w.cwd && !w.accountId && !w.model && !w.effort))
      assert.equal(p.completionRules, undefined)
      assert.equal(p.messages.length, 0)
      if (mode === 'pair') {
        assert.deepEqual(
          p.workers.map((w) => w.name),
          ['Rio', 'Scout'],
        )
        assert.deepEqual(
          p.tasks.map((task) => task.review),
          [false, true],
        )
        assert.equal(p.tasks[1].worker, p.workers[1].id)
        assert.equal(p.tasks[1].status, 'waiting')
        assert.deepEqual(p.tasks[1].deps, [request.key])
        assert.equal(p.missions.length, 1)
        const [mission] = p.missions
        assert.equal(mission.goal, request.text.trim())
        assert.deepEqual(
          mission.steps,
          p.tasks.map((task) => ({ id: task.step, task: task.id })),
        )
        assert.ok(p.tasks.every((task) => task.mission === mission.id))
        assert.equal(db.history(p).length, 5)
      } else {
        assert.deepEqual(
          p.workers.map((w) => w.name),
          ['Luna'],
        )
        assert.equal(p.workers[0].lead, true)
        assert.equal(p.tasks.length, 1)
        assert.equal(p.tasks[0].planOnly, true)
        assert.equal(p.tasks[0].review, true)
        assert.equal(p.missions, undefined)
        assert.equal(db.history(p).length, 2)
      }
      assert.deepEqual(calls, [])
    },
  )
}

test('a rejected first mission publishes no partial workers, assignments, history or starts', async (t) => {
  const { db, request, project, boot, calls } = fixture(t)
  const c = boot(true)
  const action = { ...request, mode: 'pair' }
  db.db.exec(`CREATE TEMP TRIGGER reject BEFORE INSERT ON history
    WHEN json_extract(NEW.event, '$.kind') = 'mission'
    BEGIN SELECT RAISE(ABORT, 'mission write failed'); END`)
  await assert.rejects(c.action(action), /mission write failed/)
  db.db.exec('DROP TRIGGER reject')
  c.client.emit('ready')
  await flush()
  assert.deepEqual(c.projects[0], project)
  assert.deepEqual(db.load(), [project])
  assert.deepEqual(db.history(project), [])
  assert.deepEqual(calls, [])
})

test('team launches refuse changed settings, sign-ins, pending worktrees and extra authority', async (t) => {
  const { db, request, project, boot, calls } = fixture(t)
  const c = boot(true)
  const launch = (mode, extra) => c.action({ ...request, mode, ...extra })
  for (const mode of ['solo', 'custom', '', null, {}, []]) await assert.rejects(launch(mode))
  await assert.rejects(launch('pair', { text: 'a'.repeat(4001) }), /4000/)
  for (const mode of ['pair', 'lead']) {
    for (const extra of [
      { review: true },
      { review: false },
      { worker: id() },
      { steps: [] },
      { planOnly: false },
      { expectedDefaults: { ...request.expectedDefaults, workerLimit: 7 } },
    ])
      await assert.rejects(launch(mode, extra))
    c.preparing.set(c.projects[0], new Set([mode === 'pair' ? 'scout' : 'luna']))
    await assert.rejects(launch(mode), /already being prepared/)
    c.preparing.clear()
    c.client.accountChanged = true
    await assert.rejects(launch(mode), /sign-in changed/)
    c.client.accountChanged = false
  }
  assert.deepEqual(db.load(), [project])
  assert.deepEqual(c.projects[0], project)
  assert.deepEqual(calls, [])
})

test('only a current empty shared project accepts a first prompt with its exact reviewed defaults', async (t) => {
  const { request, boot, db, project } = fixture(t)
  const c = boot()
  for (const change of [
    { text: '   ' },
    { text: 3 },
    { expectedDefaults: undefined },
    { expectedDefaults: { ...request.expectedDefaults, defaultReview: false } },
    {
      expectedDefaults: { ...request.expectedDefaults, defaultReview: false },
      review: true,
      expected: 'Plan',
    },
    { expectedDefaults: { ...request.expectedDefaults, lead: true } },
    { worker: id() },
    { expected: '' },
    { expected: ' \n\t ' },
    { expected: null },
    { expected: 1 },
    { expected: ['Plan'] },
    { review: 'false' },
    { review: 0 },
    { review: null },
    { lead: true },
    { importId: 'existing' },
    { delegation: { mode: 'project' } },
    { turnCeiling: 5 },
  ])
    await assert.rejects(c.action({ ...request, ...change }))
  assert.deepEqual(db.load(), [project])
  assert.deepEqual(c.projects[0], project)
  c.preparing.set(c.projects[0], new Set(['codex']))
  await assert.rejects(c.action(request), /already being prepared/)
  for (const settings of [
    { demo: true },
    { isolated: true },
    { tasks: [{ id: 'previous', title: 'Earlier assignment', status: 'completed', deps: [] }] },
    { workers: [{ id: 'old', name: 'Previous', chat: [], archived: true }] },
    { calls: { ['action:' + request.key]: { result: 'legacy' } } },
  ]) {
    db.save({ ...project, ...settings })
    const before = db.load()
    await assert.rejects(boot().action(request))
    assert.deepEqual(db.load(), before)
  }
})
