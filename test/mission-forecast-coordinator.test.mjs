import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate as drain } from 'node:timers/promises'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject } from '../server/store.mjs'
import { capacityPreview } from '../src/missions/capacityPreview.mjs'
import { scopePreview } from '../src/missions/scopePreview.mjs'
import { firstTurns, forecastInputs } from '../src/missions/firstTurns.mjs'

const stage = (worker, files = worker) => ({
  id: worker,
  worker,
  title: worker,
  files,
  deps: [],
  codeDeps: [],
})

// Keep the real scheduler, usage accounting and dispatch boundary. Only
// replace checkout I/O, thread binding and the provider transport.
function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = makeProject('Forecast', '/fixture', 'main')
  project.workers = ['x', 'a', 'b', 'c'].map((id) => ({ id, name: id, codex: id, imported: true, chat: [] }))
  store.save(project)
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, { threadId }) {
      assert.equal(method, 'turn/start')
      return { turn: { id: 'turn-' + threadId } }
    },
  })
  const c = new Coordinator(store, client, () => {}, {
    observeCheckout: async () => ({ dirty: false, revision: 'base' }),
  })
  c.bind = async () => {}
  const [p] = c.projects
  let key = 0
  const act = async (type, fields) => {
    const result = await c.action({ type, project: p.id, key: 'k' + ++key, ...fields })
    await drain()
    return result
  }
  const cap = (concurrent, turns = 0) => act('usageLimits', { concurrent, turns, peer: 0 })
  const task = (worker, files, parent) => act('task', { worker, title: worker, files, parent })
  async function compare(steps, expected, { trial, turnLimit = 0, proposal } = {}) {
    const snapshot = JSON.parse(JSON.stringify(c.snapshot()))
    const [view] = snapshot.projects
    const info = capacityPreview(view, steps, snapshot)
    const { queue, scope } = forecastInputs(
      view,
      steps,
      scopePreview(view, steps),
      snapshot.projects,
      proposal,
    )
    const { rows } = firstTurns(queue, steps, info, scope, trial, turnLimit)
    const forecast = rows.filter((r) => r.state === 'possible').map((r) => steps[r.stage - 1].id)
    if (trial !== undefined) await act('usageLimits', { ...view.usage.limits, concurrent: trial })
    await act('launchMission', { missionId: 'm', goal: 'Ship', steps, proposal, turnLimit })
    const launched = steps.filter((s) =>
      p.tasks.some((t) => t.mission === 'm' && t.step === s.id && t.status === 'working'),
    )
    assert.deepEqual(
      launched.map((s) => s.id),
      expected,
    )
    for (const s of launched)
      assert.equal(p.workers.find((w) => w.id === s.worker).run.turn, 'turn-' + s.worker)
    assert.deepEqual(forecast, expected, JSON.stringify(rows))
    return rows
  }
  return { p, c, task, cap, act, compare }
}

test('a trial increase keeps active slots but skips paused assignments and deliveries', async (t) => {
  const { p, c, cap, task, act, compare } = fixture(t)
  await cap(1)
  await task('x', 'live')
  await task('a', 'src')
  c.post(p, { to: 'b', kind: 'message', text: 'Review' }, 'x')
  for (const worker of ['x', 'a', 'b'])
    await act('pauseWorker', { worker, paused: true, expectedRevision: 0 })
  const rows = await compare([stage('x'), stage('a'), stage('b'), stage('c', 'src/api')], ['c'], { trial: 3 })
  for (const row of rows.slice(0, 3)) assert.equal(row.reason, 'Agent queue paused')
  const [view] = c.snapshot().projects
  assert.deepEqual(
    view.usage.workers.filter((w) => w.active).map((w) => w.worker),
    ['x', 'c'],
  )
  assert.equal(p.workers[0].run.turn, 'turn-x')
  assert.equal(p.messages[0].state, 'sent')
  await act('pauseWorker', { worker: 'b', paused: false, expectedRevision: 1 })
  assert.equal(p.workers[2].run.delivery, p.messages[0].id)
})

for (const trial of [undefined, 2, 3, 0])
  test('worker later in the roster has older work at trial cap ' + (trial ?? 'unchanged'), async (t) => {
    const { task, cap, compare } = fixture(t)
    await cap(1)
    await task('x', 'live')
    await task('b', 'src')
    const rows = await compare([stage('a', 'src/api'), stage('c')], trial === 0 || trial === 3 ? ['c'] : [], {
      trial,
    })
    assert.match(rows[0].reason, trial === undefined ? /free slot/ : /queued work/)
  })

test('overlapping queues use one slot and the remaining mission stage still needs code and review', async (t) => {
  const { task, cap, compare } = fixture(t)
  await cap(1)
  await task('x', 'live')
  await task('a', 'src')
  await task('b', 'src/api')
  const rows = await compare(
    [
      { ...stage('c'), review: true },
      { ...stage('x'), deps: ['c'], codeDeps: ['c'] },
    ],
    ['c'],
    { trial: 3 },
  )
  assert.match(rows[1].reason, /review 1 · verify commit/)
})

test('raising the project cap cannot allocate two slots to an older one-turn mission', async (t) => {
  const { cap, task, act, compare } = fixture(t)
  await cap(1)
  await task('x', 'live')
  await act('launchMission', {
    missionId: 'older',
    goal: 'Older',
    turnLimit: 1,
    steps: [stage('a'), stage('b')],
  })
  await compare([stage('c')], ['c'], { trial: 3 })
})

test('a trial increase respects a shared peer allowance for earlier messages', async (t) => {
  const { c, p, task, act, compare } = fixture(t)
  await act('usageLimits', { concurrent: 1, turns: 0, peer: 1 })
  await task('x', 'live')
  for (const to of ['a', 'b']) c.post(p, { to, kind: 'message', text: 'Review' }, 'x')
  await compare([stage('c')], ['c'], { trial: 3 })
  assert.equal(c.snapshot().projects[0].usage.waits[0].kind, 'peer')
})

test('a checking reservation parks an older queue without taking another slot', async (t) => {
  const { p, cap, task, compare } = fixture(t)
  await cap(2)
  p.workers[0].run = { task: 'verify', checking: true, key: 'binding' }
  p.tasks.push(
    { ...stage('x'), status: 'completed' },
    { ...stage('x', 'src'), id: 'verify', deps: ['x'], codeDeps: ['x'], status: 'waiting' },
  )
  await task('b', 'src/api')
  await compare([stage('a', 'src/test'), stage('c')], ['c'])
})

for (const state of ['connecting', 'running', 'connecting with no free slots'])
  test('delegated root cap while parent is ' + state, async (t) => {
    const { c, p, task, cap, compare } = fixture(t)
    const full = state.endsWith('slots')
    await cap(full ? 1 : 2, 1)
    p.workers[0].lead = true
    if (state !== 'running')
      c.bind = async (_, w) => {
        if (w.id === 'x') await new Promise(() => {})
      }
    const parent = await task('x', 'live')
    await task('a', 'src', parent)
    const rows = await compare([stage('a'), stage('c', 'src/test')], ['c'], { trial: full ? 2 : undefined })
    assert.match(rows[0].reason, full ? /allowance/ : state === 'running' ? /budget decision/ : /connecting/)
  })

test('an eligible reply resumes its task scope while a standalone question does not', async (t) => {
  for (const reply of [true, false]) {
    const { p, cap, task, compare, c } = fixture(t)
    await cap(1)
    await task('x', 'live')
    const id = await task('a', 'src')
    if (reply) {
      p.messages.push({
        id: 'q',
        kind: 'question',
        from: 'a',
        to: 'b',
        task: id,
        text: 'Check?',
        state: 'received',
      })
      c.post(p, { to: 'a', kind: 'message', replyTo: 'q', text: 'Yes' }, 'b')
    } else c.post(p, { to: 'a', kind: 'question', text: 'Check?' }, 'b')
    await compare([stage('c', 'src/test')], reply ? [] : ['c'], { trial: 0 })
  }
})

test('accepting a proposal releases its reviewer to take the next question', async (t) => {
  const { p, c, cap, compare } = fixture(t)
  await cap(1)
  const steps = [stage('b')]
  p.workers[1].lead = true
  p.tasks.push({
    ...stage('a'),
    status: 'blocked',
    planOnly: true,
    proposal: { id: 'plan', worker: 'a', goal: 'Ship', steps },
  })
  p.issues.push({ id: 'review', task: 'a', kind: 'review', proposalId: 'plan', worker: 'a', at: 1 })
  c.post(p, { to: 'a', kind: 'question', text: 'Details?' }, 'c')
  await compare(steps, [], { proposal: { task: 'a', id: 'plan' } })
  assert.equal(p.workers[1].run.turn, 'turn-a')
})

test('checkout check in another project leaves alternative checkouts and the mission cap intact', async (t) => {
  const { p, c, compare } = fixture(t)
  const other = structuredClone(p)
  other.id = 'other'
  other.tasks = [{ ...stage('x'), status: 'completed', checkRuns: [{ cwd: p.cwd, status: 'running' }] }]
  c.projects.push(other)
  c.checks.jobs.set(p.cwd, {})
  p.workers[2].cwd = p.workers[3].cwd = '/other'
  await compare([stage('a'), stage('b'), stage('c')], ['b'], { turnLimit: 1 })
})
