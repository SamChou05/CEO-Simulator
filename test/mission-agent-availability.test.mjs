import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'
import { CodexPool } from '../server/accounts/pool.mjs'
import { firstTurns, forecastInputs } from '../src/missions/firstTurns.mjs'
import { capacityPreview } from '../src/missions/capacityPreview.mjs'
import { scopePreview } from '../src/missions/scopePreview.mjs'

const {
  outputFiles: [file],
} = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `
    export {agentAvailability} from './src/missions/agentAvailability'
    export {accountAdvice} from './src/missions/compareAccounts'
  `,
  },
  bundle: true,
  format: 'esm',
  write: false,
  minify: true,
})
const { agentAvailability, accountAdvice } = await import(
  'data:text/javascript;base64,' + Buffer.from(file.contents).toString('base64')
)
const order = [
  { id: 'work', name: 'Studio' },
  { id: 'default', name: 'Default' },
]
const catalog = { online: true, signedIn: true, models: [{ id: 'Alpha', efforts: ['medium', 'high'] }] }
const owners = () => [
  { id: 'Ada', name: 'Ada', role: 'Dev', chat: [] },
  { id: 'Ben', name: 'Ben', role: 'Dev', chat: [], accountId: 'work' },
]

test('an approved profile remains first even when its only agent cannot take a stage', async (t) => {
  for (const paused of [true, false])
    for (const selected of ['Ada', 'Ben']) {
      const db = new Store(':memory:')
      t.after(() => db.close())
      const starts = []
      const project = makeProject('QA', '/fixture', 'main')
      project.workers = owners()
      project.workers[1].queuePaused = paused
      project.effortPolicy = 'medium'
      db.save(project)
      const pool = new CodexPool(
        order.map((a) => ({
          ...a,
          client: Object.assign(new EventEmitter(), {
            ...catalog,
            accountDefault: 'Alpha',
            async rpc(method) {
              if (method === 'thread/start') return { thread: { id: 'same', status: { type: 'idle' } } }
              if (method === 'turn/start') {
                starts.push(a.name)
                return { turn: { id: id() } }
              }
              throw Error(method)
            },
          }),
        })),
      )
      const c = new Coordinator(db, pool, undefined, { observeCheckout: () => ({ dirty: false }) })
      // Skip the filesystem checkout, preserving real account-scoped thread IDs.
      c.bind = async (_p, w) => {
        w.codex = (await c.transport(w).rpc('thread/start', {})).thread.id
      }
      const act = async (type, fields) => {
        await c.action({ type, project: project.id, key: id(), ...fields })
        await flush()
      }
      await act('accountRecommendations', { order, expectedRevision: 0 })
      await act('usageLimits', { concurrent: paused ? 1 : 2, turns: 0, peer: 0 })
      if (!paused) await act('task', { worker: 'Ben', title: 'Existing work', files: 'other.js' })
      starts.length = 0
      const s = c.snapshot(),
        p = s.projects[0],
        w = p.workers.find((w) => w.id === selected)
      const steps = [
        { id: 'test', worker: selected, title: 'Test', files: 'test.js', deps: [], codeDeps: [] },
      ]
      const info = capacityPreview(p, steps, s)
      const { queue, scope } = forecastInputs(p, steps, scopePreview(p, steps))
      const estimate = firstTurns(queue, steps, info, scope)
      const { first, checks } = accountAdvice(p, w, s, Date.now())
      const { primary, alternative } = agentAvailability(p, s, w, checks)
      const reason = paused ? 'Agent queue paused' : 'Owner busy'
      assert.equal(first.name, 'Studio')
      assert.equal(info.free, 1)
      assert.deepEqual(primary, { id: 'Ben', name: 'Ben', reason })
      assert.deepEqual(alternative, { agent: 'Ada', account: 'Default' })
      assert.equal(estimate.rows[0].reason, selected === 'Ada' ? 'Could start' : reason)
      await act('launchMission', { missionId: 'release', goal: 'Review', steps })
      assert.deepEqual(starts, selected === 'Ada' ? ['Default'] : [])
      assert.equal(c.snapshot().projects[0].tasks.find((t) => t.title === 'Test').worker, selected)
    }
})

function fixture() {
  const workers = owners().map((w) => ({ ...w, nextSettings: { model: 'Alpha', effort: 'medium' } }))
  const p = {
    id: 'project',
    workers,
    cwd: '/fixture',
    effortPolicy: 'medium',
    issues: [],
    tasks: [],
    messages: [],
    usage: {
      limits: { concurrent: 2 },
      workers: workers.map((w) => ({ worker: w.id, active: false })),
      waits: [],
    },
  }
  const s = {
    ...catalog,
    defaultModel: 'Alpha',
    projects: [p],
    accounts: order.map((a) => ({ ...a, ...catalog, defaultModel: 'Alpha' })),
  }
  const check = (checks = order.map((a) => ({ ...a, match: true }))) =>
    agentAvailability(p, s, workers[0], checks)
  return { p, s, check }
}

test('existing holds, messages, checkout checks and uncertain evidence never become idle alternatives', () => {
  const { p, s, check } = fixture()
  const [ada, ben] = p.workers
  ben.queuePaused = true
  const blocked = () => check().alternative === undefined
  p.usage.waits = [{ worker: 'Ada', kind: 'turns' }]
  assert.ok(blocked())
  p.usage.waits = []
  p.issues = [{ worker: 'Ada', kind: 'permission' }]
  assert.ok(blocked())
  p.issues = []
  p.messages = [{ to: 'Ada', state: 'sent', kind: 'message' }]
  assert.ok(blocked())
  p.messages[0].defer = true
  assert.equal(check().alternative.agent, 'Ada')
  s.projects.push({ id: 'other', tasks: [{ checkRuns: [{ status: 'running', cwd: p.cwd }] }] })
  assert.ok(blocked())
  s.projects.pop()
  s.workspaceCapacity = { limit: 1, occupied: 1, connecting: 0, revision: 1 }
  assert.ok(blocked())
  s.workspaceCapacity.occupied = 0
  ada.effortHold = 'Model held'
  assert.ok(blocked())
  delete ada.effortHold
  delete ada.nextSettings
  assert.ok(blocked())
  ada.nextSettings = ben.nextSettings
  p.usage.workers.pop()
  assert.ok(blocked())
})

test('only approved, matching role, model and effort queues count', () => {
  const { p, check } = fixture()
  const [, ben] = p.workers
  ben.queuePaused = true
  const excluded = order.map((a) => ({ ...a, match: a.id === 'work' }))
  assert.equal(check(excluded).alternative, undefined)
  assert.equal(check(excluded).matches.has('default'), false)
  for (const overrides of [{ lead: true }, { archived: true }, { model: 'Beta' }, { effort: 'high' }]) {
    p.workers[1] = { ...ben, ...overrides }
    assert.equal(check().primary, undefined)
    assert.equal(check().alternative.agent, 'Ada')
  }
  p.workers[1] = ben
  p.workers.push({ ...ben, id: 'Cam', name: 'Cam', queuePaused: false })
  p.usage.workers.push({ worker: 'Cam', active: false })
  assert.equal(check().primary.name, 'Cam')
  assert.equal(check().alternative, undefined)
  assert.equal(check().matches.get('work').length, 2)
})

function comparison() {
  const { p, s } = fixture()
  const [ada, ben] = p.workers
  ben.queuePaused = true
  ben.cwd = '/studio'
  const cam = { ...ada, id: 'Cam', name: 'Cam', cwd: '/isolated' }
  p.workers.push(cam)
  p.usage.workers.push({ worker: cam.id, active: false })
  const steps = [
    { id: 'docs', worker: ben.id, files: 'README.md', deps: [] },
    { id: 'api', worker: ben.id, files: 'src/api.ts', deps: [] },
  ]
  const checks = order.map((a) => ({ ...a, match: true }))
  const compare = (stages = [1, 2]) => agentAvailability(p, s, ben, checks, undefined, { steps, stages })
  return { p, s, ada, ben, cam, steps, compare }
}

test('all unpinned stages must fit the actual checkout of an idle alternative', () => {
  const { p, steps, compare, cam } = comparison()
  const task = { id: 'task', worker: 'Ben', files: './src/', status: 'working' }
  p.tasks.push(task)
  const ben = p.workers[1]
  delete ben.cwd
  const before = structuredClone({ p, steps })
  const result = compare()
  assert.equal(result.primary.reason, 'Agent queue paused')
  assert.match(result.matches.get('default')[0].reason, /Stage 2 .*overlap/)
  assert.deepEqual(result.alternative, { agent: 'Cam', account: 'Default' })
  assert.equal(compare([1]).alternative.agent, 'Ada')
  assert.deepEqual({ p, steps }, before)
  delete cam.cwd
  task.status = 'blocked'
  assert.equal(compare().alternative, undefined)
  assert.match(compare().conflict.reason, /Stage 2 .*overlap/)
  task.status = 'waiting'
  ben.run = { key: 'bind', task: task.id, checking: true }
  assert.match(compare().conflict.reason, /Checkout check in progress/)
  delete ben.run
  task.status = 'done'
  assert.equal(compare().alternative.agent, 'Ada')
})

test('other draft owners and pinned stages stay in place, including on a shared checkout', () => {
  const { steps, ben, cam, compare } = comparison()
  delete cam.cwd
  steps[0].files = 'src'
  steps[0].worker = cam.id
  const result = compare([2])
  assert.match(result.matches.get('default')[0].reason, /Stage 2 overlaps stage 1/)
  // Cam already owns stage 1. Both stages would run on just one queue.
  assert.equal(result.alternative.agent, 'Cam')
  steps[0].worker = ben.id
  delete ben.cwd
  assert.equal(compare([2]).alternative, undefined)
  assert.equal(compare().alternative.agent, 'Ada')
  steps[1].deps = ['docs']
  assert.equal(compare([2]).alternative.agent, 'Ada')
})

test('missing scope, stale ownership or an unknown checkout cannot confirm an idle alternative', () => {
  const { p, s, ben, compare, steps } = comparison()
  p.activityStale = true
  assert.ok(accountAdvice(p, ben, s, Date.now()).wait)
  delete p.activityStale
  delete p.cwd
  assert.equal(compare().alternative.agent, 'Cam')
  steps[1].files = ''
  assert.equal(compare().alternative, undefined)
  assert.match(compare().matches.get('default')[1].reason, /Stage 2 .*Scope unknown/)
  steps[1].worker = 'Ada'
  assert.match(compare().conflict.reason, /ownership changed/)
})

test('a saved thread on another account cannot become an idle suggestion', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const pool = new CodexPool(
    order.map((a) => ({
      ...a,
      client: Object.assign(new EventEmitter(), {
        ...catalog,
        accountDefault: 'Alpha',
        async rpc(method) {
          assert.equal(method, 'thread/start')
          return { thread: { id: 'same' } }
        },
      }),
    })),
  )
  const thread = async (account) => (await pool.forAccount(account).rpc('thread/start', {})).thread.id
  const project = makeProject('Saved queues', '/fixture', 'main')
  project.effortPolicy = 'medium'
  const [ada, ben] = owners()
  // The saved Studio worker still points to a Default thread. Both
  // connections are live and advertise identical models and efforts.
  ben.codex = await thread('default')
  const cam = { ...ben, id: 'Cam', name: 'Cam', codex: await thread('work') }
  project.workers = [ada, ben, cam]
  db.save(project)
  const c = new Coordinator(db, pool)
  const act = (type, fields) => c.action({ type, key: id(), project: project.id, ...fields })
  await act('accountRecommendations', { order, expectedRevision: 0 })
  const snapshot = c.snapshot()
  const [p] = snapshot.projects
  const steps = [{ id: 'build', title: 'Build', worker: ada.id, files: 'api.ts', deps: [], codeDeps: [] }]
  const { checks } = accountAdvice(p, p.workers[0], snapshot, Date.now())
  assert.ok(checks[0].match)
  const { primary, matches } = agentAvailability(p, snapshot, p.workers[0], checks, undefined, {
    steps,
    stages: [1],
  })
  const [live] = c.projects
  assert.equal(p.workers[1].threadAccountMismatch, true)
  assert.equal(p.workers[2].threadAccountMismatch, undefined)
  assert.equal(live.workers[1].threadAccountMismatch, undefined)
  assert.equal(c.readyForTurn(live, live.workers[1]), false)
  assert.equal(c.readyForTurn(live, live.workers[2]), true)
  await assert.rejects(
    act('launchMission', {
      missionId: 'release',
      goal: 'Build API',
      steps: [{ ...steps[0], worker: ben.id }],
    }),
    /thread account changed/,
  )
  assert.equal(live.tasks.length, 0)
  // Ordinary assignments already queued for the conflicting owner stay held.
  await act('task', { worker: ben.id, title: 'Build API' })
  await flush()
  assert.equal(live.tasks[0].status, 'queued')
  assert.equal(live.workers[1].run, undefined)
  assert.equal(primary.id, cam.id)
  assert.equal(primary.reason, undefined)
  assert.match(matches.get('work').find((a) => a.id === ben.id).reason, /thread.*account/i)
})

test('removing the last additional profile preserves valid mission queues without using Default', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Removed', '/fixture', 'main')
  project.workers = owners()
  db.save(project)
  const calls = []
  const client = Object.assign(new EventEmitter(), catalog, {
    async rpc(method) {
      calls.push(method)
      throw Error('No route on Default')
    },
  })
  const c = new Coordinator(db, client)
  const [p] = c.projects
  const worker = p.workers[1]
  const launch = () =>
    c.action({
      project: p.id,
      type: 'launchMission',
      key: id(),
      missionId: 'review',
      goal: 'Review',
      steps: [{ id: 'audit', worker: worker.id, title: 'Audit', files: '', deps: [], codeDeps: [] }],
    })
  const conflict = () => c.snapshot().projects[0].workers[1].threadAccountMismatch
  for (const handle of ['same', 'acct:elsewhere:c2FtZQ', 'acct:work:c2FtZQ:extra', 'acct:work:c2FtZQ==']) {
    worker.codex = handle
    assert.equal(conflict(), true)
    await assert.rejects(launch(), /thread account changed/)
    assert.equal(p.tasks.length, 0)
  }
  worker.codex = 'acct:work:c2FtZQ'
  assert.equal(conflict(), undefined)
  assert.equal(c.readyForTurn(p, worker), false)
  await launch()
  await flush()
  assert.equal(p.tasks[0].status, 'queued')
  assert.deepEqual(calls, [])
})

test('preview follows the dispatch binding check even for malformed and restored native IDs', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const pool = new CodexPool(order.map((a) => ({ ...a, client: Object.assign(new EventEmitter(), catalog) })))
  const project = makeProject('Routing', '/fixture', 'main')
  project.workers = owners()
  db.save(project)
  const c = new Coordinator(db, pool)
  const [live] = c.projects
  for (const [index, codex, blocked] of [
    [0, 'acct:work:c2FtZQ', true],
    [0, 'same', false],
    [1, 'acct:work2:c2FtZQ', true],
    [1, 'acct:work:c2FtZQ:extra', true],
    [1, 'acct:work:c2FtZQ', false],
    [1, undefined, false],
  ]) {
    const w = live.workers[index]
    w.codex = codex
    const snapshot = c.snapshot()
    const p = snapshot.projects[0]
    assert.equal(c.readyForTurn(live, w), !blocked)
    assert.equal(capacityPreview(p, [], snapshot).accountHolds.has(w.id), blocked)
  }
})

// Use identical drafts and change only the explicitly launched second owner.
async function launchRoots(t, target) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Parallel roots', '/fixture', 'main')
  const [ada, ben] = owners()
  ada.queuePaused = true
  const cam = { ...ben, id: 'Cam', name: 'Cam', chat: [] }
  project.workers = [ada, ben, cam]
  project.effortPolicy = 'medium'
  db.save(project)
  const starts = []
  const pool = new CodexPool(
    order.map((a) => ({
      ...a,
      client: Object.assign(new EventEmitter(), {
        ...catalog,
        accountDefault: 'Alpha',
        async rpc(method, params) {
          if (method === 'thread/start') return { thread: { id: params.label } }
          assert.equal(method, 'turn/start')
          starts.push(a.id + '/' + params.threadId)
          return { turn: { id: id() } }
        },
      }),
    })),
  )
  const c = new Coordinator(db, pool, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async (_p, w) => {
    w.codex = (await c.transport(w).rpc('thread/start', { label: w.id })).thread.id
  }
  const act = (type, fields) => c.action({ type, project: project.id, key: id(), ...fields })
  await act('accountRecommendations', { order, expectedRevision: 0 })
  await act('usageLimits', { concurrent: 2, turns: 0, peer: 0 })
  const snapshot = c.snapshot()
  const [p] = snapshot.projects
  const [owner] = p.workers
  const steps = [
    { id: 'api', worker: ben.id, title: 'API', files: 'api.ts', deps: [], codeDeps: [] },
    { id: 'docs', worker: owner.id, title: 'Docs', files: 'README.md', deps: [], codeDeps: [] },
  ]
  assert.equal(capacityPreview(p, steps, snapshot).free, 2)
  const { checks } = accountAdvice(p, owner, snapshot, Date.now())
  const { suggestedId, primary, matches } = agentAvailability(p, snapshot, owner, checks, undefined, {
    steps,
    stages: [2],
  })
  const idle = matches.get('work').filter((a) => !a.reason)
  assert.deepEqual(idle.map((a) => a.id).sort(), [ben.id, cam.id])
  assert.deepEqual(starts, [])
  assert.equal(c.projects[0].tasks.length, 0)
  const launch = {
    key: id(),
    missionId: 'release',
    goal: 'Ship API',
    steps: [steps[0], { ...steps[1], worker: target }],
  }
  await act('launchMission', launch)
  await flush()
  await act('launchMission', launch)
  await flush()
  const { tasks } = c.projects[0]
  assert.equal(tasks.length, 2)
  assert.equal(tasks.find((t) => t.step === 'api').status, 'working')
  const docs = tasks.find((t) => t.step === 'docs')
  assert.equal(docs.worker, target)
  return { suggestedId, primary, starts: starts.sort(), docs }
}

test('two independent roots on one agent serialize despite two slots', async (t) => {
  const { starts, docs } = await launchRoots(t, 'Ben')
  assert.deepEqual(starts, ['work/Ben'])
  assert.equal(docs.status, 'queued')
})

test('prefer the idle agent without an independent draft root so both slots can be used', async (t) => {
  const { starts, docs, suggestedId, primary } = await launchRoots(t, 'Cam')
  assert.deepEqual(starts, ['work/Ben', 'work/Cam'])
  assert.equal(docs.status, 'working')
  assert.deepEqual([suggestedId, primary.id], ['Cam', 'Cam'])
})

test('mission advice respects saved provider ownership and independent-text restrictions', async (t) => {
  const model = 'claude-sonnet-4-6'
  for (const [saved, provider] of [
    ['codex', 'claude'],
    ['claude', 'codex'],
    ['claude', 'claude'],
  ]) {
    const mismatch = saved !== provider
    const reason = mismatch ? /Thread and account do not match/ : /independent text assignments/
    const db = new Store(':memory:')
    t.after(() => db.close())
    const calls = []
    const pool = new CodexPool(
      order.map((a) => ({
        ...a,
        client: Object.assign(new EventEmitter(), {
          ...catalog,
          models: [{ id: model, efforts: ['medium'] }],
          provider: a.id === 'work' ? provider : 'codex',
          async rpc(method) {
            calls.push([a.id, method])
            throw Error('No transport expected')
          },
        }),
      })),
    )
    const project = makeProject('Recycled', '/fixture', 'main')
    const [ada, ben] = owners()
    // Deliberately identical model strings. Only the binding distinguishes the providers.
    Object.assign(ada, { model, effort: 'medium' })
    Object.assign(ben, { model, effort: 'medium', lead: false, receiveDelegation: false })
    if (saved === 'claude') ben.provider = 'claude'
    project.workers = [ada, ben]
    project.accountRecommendations = { order, revision: 1 }
    db.save(project)
    const c = new Coordinator(db, pool)
    const snapshot = c.snapshot()
    const [p] = snapshot.projects
    const worker = p.workers[1]
    assert.equal(!!worker.threadAccountMismatch, mismatch)
    assert.equal(c.readyForTurn(c.projects[0], c.projects[0].workers[1]), !mismatch)
    const steps = [{ id: 'audit', worker: ben.id, title: 'Audit', files: '', deps: [], codeDeps: [] }]
    const info = capacityPreview(p, steps, snapshot)
    const { queue, scope } = forecastInputs(p, steps, scopePreview(p, steps))
    assert.match(firstTurns(queue, steps, info, scope).rows[0].reason, reason)
    assert.equal(info.accountHolds.has(worker.id), mismatch)
    const launch = c.action({
      project: p.id,
      type: 'launchMission',
      key: id(),
      missionId: 'audit',
      goal: 'Audit',
      steps,
      expectedOwners: [{ id: worker.id, version: worker.missionVersion }],
    })
    await assert.rejects(
      launch,
      mismatch ? /provider or thread account changed/ : /independent text assignments/,
    )
    assert.equal(c.projects[0].tasks.length, 0)
    if (saved === 'codex') {
      await c.action({ project: p.id, type: 'task', key: id(), title: 'Audit', worker: ben.id })
      assert.equal(c.projects[0].tasks[0].status, 'queued')
      assert.equal(c.projects[0].tasks[0].worker, ben.id)
    }
    await flush()
    assert.deepEqual(calls, [])
    const advice = accountAdvice(p, worker, snapshot, Date.now())
    assert.equal(advice.first, undefined)
    assert.match(advice.wait, reason)
    if (provider === 'claude') {
      const control = accountAdvice(p, p.workers[0], snapshot, Date.now())
      assert.equal(control.first.id, 'default')
      assert.match(control.checks[0].reason, /independent text assignments/)
    }
  }
})
