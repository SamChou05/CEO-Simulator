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
  const cap = (concurrent, turns = 0) =>
    act('usageLimits', {
      concurrent,
      turns,
      peer: 0,
      expectedRevision: c.snapshot().projects[0].usage.limitRevision,
    })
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
    if (trial !== undefined)
      await act('usageLimits', {
        ...view.usage.limits,
        concurrent: trial,
        expectedRevision: view.usage.limitRevision,
      })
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

function holdBinding(c, ...ids) {
  c.bind = async (_, w) => {
    if (ids.includes(w.id)) await new Promise(() => {})
  }
}
function holdSubmission(c) {
  const rpc = c.client.rpc
  c.client.rpc = async (method, data) => (data.threadId === 'x' ? new Promise(() => {}) : rpc(method, data))
}
const pauseBind = (act, paused) =>
  act('pauseWorker', { worker: 'x', paused, expectedRevision: paused ? 0 : 1 })

test('pausing an uncharged bind releases its slot but never its owner or file scope', async (t) => {
  const { c, act, cap, task, compare } = fixture(t)
  holdBinding(c, 'x')
  await cap(1)
  await task('x', 'src')
  await pauseBind(act, true)
  const rows = await compare([stage('x'), stage('a', 'src/ui'), stage('c')], ['c'])
  assert.equal(rows[0].reason, 'Agent queue paused')
  assert.match(rows[1].reason, /Files in use/)
})

test('a paused submitted start keeps its slot while awaiting acknowledgement', async (t) => {
  const { c, act, cap, task, compare } = fixture(t)
  holdSubmission(c)
  await cap(1)
  await task('x', 'src')
  await pauseBind(act, true)
  const [view] = c.snapshot().projects
  assert.equal(view.workers[0].run.turn, undefined)
  assert.ok(view.usage.workers[0].startedAt)
  const rows = await compare([stage('x'), stage('c')], [])
  assert.equal(rows[1].reason, 'Needs a free slot')
})

test('an unconfirmed turn spends the older mission allowance exactly once', async (t) => {
  const { c, act, cap, compare } = fixture(t)
  holdSubmission(c)
  await cap(1)
  await act('launchMission', {
    missionId: 'prior',
    goal: 'Prior',
    turnLimit: 2,
    steps: [stage('x'), stage('a')],
  })
  await pauseBind(act, true)
  const [view] = c.snapshot().projects
  assert.equal(view.usage.missions[0].total, 1)
  assert.equal(view.workers[0].run.turn, undefined)
  const rows = await compare([stage('c')], [], { trial: 2 })
  assert.equal(rows[0].reason, 'Needs a free slot')
})

for (const shared of ['concurrent', 'mission', 'root', 'peer'])
  test('trial cap reflects competing binds sharing a ' + shared + ' limit', async (t) => {
    const { c, p, act, task, compare } = fixture(t)
    holdBinding(c, 'x', 'a')
    await act('usageLimits', { concurrent: 1, turns: +(shared === 'root'), peer: +(shared === 'peer') })
    if (shared === 'mission') {
      await act('launchMission', {
        missionId: 'prior',
        goal: 'Prior',
        turnLimit: 1,
        steps: [stage('x'), stage('a')],
      })
    } else if (shared === 'peer') {
      p.messages = ['x', 'a'].map((to) => ({
        id: 'm' + to,
        usageRoot: 'message:shared',
        kind: 'message',
        to,
        from: 'c',
        text: 'Info',
        state: 'sent',
        at: Date.now(),
      }))
      c.pump(p)
      await drain()
    } else {
      p.workers[0].lead = true
      const parent = await task('x', 'src')
      await task('a', 'app', shared === 'root' ? parent : undefined)
    }
    await pauseBind(act, true)
    await pauseBind(act, false)
    const snapshot = JSON.parse(JSON.stringify(c.snapshot()))
    const [view] = snapshot.projects
    assert.deepEqual(
      view.usage.workers.filter((row) => row.active).map((row) => row.worker),
      ['x'],
    )
    const steps = [stage('x'), stage('a'), stage('c')]
    const info = capacityPreview(view, steps, snapshot)
    assert.equal(info.active, 1)
    assert.deepEqual(
      info.owners.map((o) => o.busy),
      [true, true, false],
    )
    const { queue, scope } = forecastInputs(view, steps, scopePreview(view, steps))
    const trial = firstTurns(queue, steps, info, scope, 2)
    assert.equal(trial.restored, shared === 'concurrent' ? 1 : 0)
    assert.equal(trial.free, shared === 'concurrent' ? 0 : 1)
    const rows = await compare(steps, shared === 'concurrent' ? [] : ['c'], { trial: 2 })
    assert.equal(rows[1].reason, 'Owner busy')
  })

test('a cap increase restores pending root charges before older delegated queues', async (t) => {
  const { p, c, cap, task, compare } = fixture(t)
  holdBinding(c, 'a')
  p.workers[1].lead = true
  await cap(2, 1)
  await task('x', 'live')
  const parent = await task('a', 'app')
  await cap(1, 1)
  await task('b', 'other', parent)
  const rows = await compare([stage('b'), stage('c')], ['c'], { trial: 3 })
  assert.match(rows[0].reason, /allowance/)
})

test('legacy deliveries without a root still share their source assignment allowance', async (t) => {
  const { c, p, cap, act, compare } = fixture(t)
  holdBinding(c, 'x', 'a')
  await cap(1, 1)
  p.tasks.push({ ...stage('b'), status: 'completed' })
  const common = { from: 'b', kind: 'message', state: 'sent', text: 'Note', at: Date.now() }
  p.messages.push(
    { ...common, id: 'first', to: 'x', task: 'b' },
    { ...common, id: 'reply', to: 'a', replyTo: 'first' },
  )
  c.pump(p)
  await drain()
  await pauseBind(act, true)
  await pauseBind(act, false)
  assert.ok(p.workers[0].run && p.workers[1].run)
  await compare([stage('c')], ['c'], { trial: 2 })
})

test('a trial cap shares only the remaining lifetime starts across two delegates after renewal', async (t) => {
  const { c, p, task, cap, act, compare } = fixture(t)
  p.workers[0].lead = true
  await cap(1, 1)
  const parent = await task('x', 'src')
  const root = 'task:' + parent
  await task('a', 'web', parent)
  await task('b', 'api', parent)
  await act('usageRenew', { root, total: 1 })
  await cap(1)
  const [view] = c.snapshot().projects
  await act('usageCeiling', {
    root,
    expectedRevision: view.usage.limitRevision,
    expectedAssignmentVersion: view.tasks.find((t) => t.id === parent).assignmentVersion,
    expectedWorker: 'x',
    total: 1,
    turnLimit: 0,
    nextLimit: 2,
  })
  assert.deepEqual(p.usage.roots[root], { total: 1, turns: 0, peer: 0 })
  await compare([stage('c')], ['c'], { trial: 3 })
  assert.equal(p.usage.roots[root].total, 2)
  assert.equal(c.snapshot().projects[0].usage.waits[0].kind, 'ceiling')
})

test('workspace rotation reserves overlapping paths in the same order as live dispatch', async (t) => {
  const { act, c, p, task, compare } = fixture(t)
  await act('workspaceCapacity', { limit: 2, expectedRevision: 0 })
  await task('b', 'notes.md')
  c.client.emit('event', {
    method: 'turn/completed',
    params: { threadId: 'b', turn: { id: 'turn-b', status: 'completed' } },
  })
  await drain()
  assert.equal(p.tasks[0].status, 'completed')
  // The next pass starts with c. Its broader path blocks a and b even
  // though both would fit if this were the first pass in roster order.
  await compare([stage('a', 'src/a'), stage('b', 'src/b'), stage('c', 'src')], ['c'])
})
