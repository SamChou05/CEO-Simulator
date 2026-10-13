// Offline. Delay the selected profile's real Coordinator bind after a reviewed switch.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { projectDefaults } from '../server/project-defaults.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const {
  outputFiles: [bundle],
} = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `
    export {ownerSuggestion} from './src/missions/ownerSuggestion'
    export {accountPinKey} from './src/missions/useDraftAccountPins'
  `,
  },
  write: false,
  format: 'esm',
  bundle: true,
  minify: true,
})
const { ownerSuggestion, accountPinKey } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.contents).toString('base64')
)

const order = [
  { id: 'default', name: 'Default' },
  { id: 'studio', name: 'Studio' },
]
// Deliberately identical native ids on both accounts.
const threadId = '11111111-1111-4111-8111-111111111111'
class Profile extends EventEmitter {
  online = true
  signedIn = true
  accountDefault = 'docs'
  models = [{ id: 'docs', efforts: ['medium', 'high'], defaultEffort: 'medium' }]
  starts = []
  answers = []
  binds = 0
  async rpc(method, params) {
    if (method === 'thread/start') {
      this.binds++
      if (this.gate) await this.gate.promise
      return { thread: { id: threadId, status: { type: 'idle' } } }
    }
    if (method === 'turn/start') {
      this.starts.push(params)
      return { turn: { id: 'turn', status: 'inProgress' } }
    }
    if (method === 'thread/name/set') return {}
    throw Error('Unexpected RPC: ' + method)
  }
  ask(command) {
    this.emit('request', {
      method: 'item/commandExecution/requestApproval',
      id: 7,
      params: { threadId, turnId: 'turn', itemId: 'check', command },
    })
  }
  answer(key, reply) {
    this.answers.push([key, reply.decision])
  }
  async refreshAccount() {}
}

async function launchDuringBind(t, { turnLimit, managed = true } = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Guide', temporaryRepository(t), 'main')
  if (managed) {
    project.effortPolicy = 'medium'
    project.workerModel = 'docs'
  }
  db.save(project)
  const clients = [new Profile(), new Profile()]
  const [primary, studio] = clients
  const pool = new CodexPool(order.map((profile, i) => ({ ...profile, client: clients[i] })))
  const c = new Coordinator(db, pool, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  const [p] = c.projects
  const act = async (type, fields) => {
    const result = await c.action({ type, project: p.id, key: id(), ...fields })
    await flush()
    return result
  }
  const a = await act('worker', { name: 'Ava', role: 'Docs' })
  const b = await act('worker', {
    name: 'Bea',
    role: 'Docs',
    accountId: 'studio',
    ...(!managed && { model: 'docs', effort: 'medium' }),
  })
  await act('accountRecommendations', { order, expectedRevision: 0 })
  await act('pauseWorker', { worker: a, paused: true, expectedRevision: 0 })
  const original = [1, 2].map((n) => ({
    id: 'part-' + n,
    worker: a,
    title: 'Check part ' + n,
    context: '',
    expected: '',
    files: 'part' + n + '.md',
    deps: [],
    codeDeps: [],
    review: false,
  }))
  const snapshot = c.snapshot()
  const view = snapshot.projects[0]
  const owner = view.workers.find((w) => w.id === a)
  const pins = [accountPinKey(p.id, original[0].id, owner)]
  const suggestion = ownerSuggestion(view, snapshot, owner, original, [1, 2], pins, Date.now(), { turnLimit })
  assert.ok(suggestion)
  const { from, to, stages } = suggestion
  assert.deepEqual([from.id, to.id, stages], [a, b, [2]])
  const steps = original.map((step, i) => (stages.includes(i + 1) ? { ...step, worker: to.id } : step))
  const expectedOwners = [from, to].map((w) => ({ id: w.id, version: w.missionVersion }))
  const launch = { missionId: id(), goal: 'Check release docs', steps, expectedOwners, turnLimit }
  assert.deepEqual(
    clients.map((client) => client.binds),
    [0, 0],
  )
  studio.gate = Promise.withResolvers()
  for (let i = 0; i < 2; i++) assert.equal(await act('launchMission', launch), launch.missionId)
  assert.deepEqual(
    clients.map((client) => client.binds),
    [0, 1],
  )
  const tasks = [a, b].map((worker) => p.tasks.find((task) => task.worker === worker))
  const counts = (first, second) => {
    assert.equal(p.tasks.length, 2)
    assert.deepEqual(
      clients.map((client) => client.starts.length),
      [first, second],
    )
    assert.deepEqual(
      tasks.map((task) => task.attempts?.filter((a) => a.turn).length || 0),
      [first, second],
    )
    for (const [i, client] of clients.entries())
      for (const start of client.starts) {
        assert.equal(start.input[0].text, tasks[i].title)
        assert.equal(start.clientUserMessageId, tasks[i].attempts.find((a) => a.turn).id)
      }
    const { usage } = c.snapshot().projects[0]
    assert.deepEqual(
      [a, b].map((worker) => usage.workers.find((w) => w.worker === worker)?.turns ?? 0),
      [first, second],
    )
  }
  counts(0, 0)
  const release = async () => {
    studio.gate.resolve()
    await flush()
  }
  const resume = () => act('pauseWorker', { worker: a, paused: false, expectedRevision: 1 })
  return { c, p, act, primary, studio, counts, release, resume, tasks }
}

for (const loss of ['disconnect', 'sign-out', 'model', 'effort']) {
  test('switched stage cannot start on ' + loss + ' during bind', async (t) => {
    const { c, studio, release, counts, tasks, resume } = await launchDuringBind(t)
    if (loss === 'disconnect') {
      studio.online = false
      studio.emit('offline', 'Lost connection')
    } else if (loss === 'sign-out') studio.signedIn = false
    else if (loss === 'model') studio.models = []
    else studio.models[0].efforts = ['low']
    await release()
    counts(0, 0)
    assert.equal(tasks[1].status, loss === 'disconnect' ? 'interrupted' : 'queued')
    if (loss === 'model' || loss === 'effort')
      assert.ok(c.snapshot().projects[0].workers.find((w) => w.id === tasks[1].worker).effortHold)
    await resume()
    counts(1, 0)
    studio.online = studio.signedIn = true
    studio.models = [{ id: 'docs', efforts: ['high'], defaultEffort: 'high' }]
    studio.emit('ready')
    await flush()
    counts(1, loss === 'disconnect' ? 0 : 1)
    if (loss === 'disconnect') {
      // A bind interruption leaves a human-reviewable reservation, never a charge.
      const [attempt] = tasks[1].attempts
      assert.equal(attempt.status, 'interrupted')
      assert.equal(attempt.turn, undefined)
      assert.equal(tasks[1].attempts.length, 1)
    } else assert.equal(studio.starts[0].effort, 'high')
  })
}

test('a model selected during checkout must be listed on Studio even if Default supports it', async (t) => {
  const { p, c, act, primary, studio, release, counts, tasks } = await launchDuringBind(t)
  const inspection = Promise.withResolvers()
  const entered = Promise.withResolvers()
  c.observeCheckout = () => {
    entered.resolve()
    return inspection.promise
  }
  await release()
  await entered.promise
  const next = { id: 'next', efforts: ['high'], defaultEffort: 'high' }
  primary.models.push(next)
  await act('limits', { workerLimit: 0, expectedDefaults: projectDefaults(p), workerModel: 'next' })
  inspection.resolve({ branch: 'main', dirty: false })
  await flush()
  counts(0, 0)
  assert.equal(tasks[1].status, 'queued')
  studio.models.push(next)
  studio.emit('ready')
  await flush()
  counts(0, 1)
  assert.deepEqual([studio.starts[0].model, studio.starts[0].effort], ['next', 'high'])
})

test('recommendation edits do not rebind a reviewed owner, current effort and per-profile approvals apply', async (t) => {
  const { p, act, primary, studio, counts, release, resume, tasks } = await launchDuringBind(t)
  await act('accountRecommendations', { order: [order[0]], expectedRevision: 1 })
  await act('limits', { workerLimit: 0, expectedDefaults: projectDefaults(p), effortPolicy: 'high' })
  await resume()
  counts(1, 0)
  await release()
  counts(1, 1)
  const attempt = tasks[1].attempts[0]
  assert.equal(attempt.accountId, 'studio')
  assert.deepEqual(attempt.settings, { model: 'docs', effort: 'high' })
  assert.deepEqual([studio.starts[0].model, studio.starts[0].effort], ['docs', 'high'])
  primary.ask('check first')
  studio.ask('check second')
  const issues = tasks.map((task) =>
    p.issues.find((issue) => issue.kind === 'permission' && issue.task === task.id),
  )
  assert.deepEqual(
    issues.map((i) => i.reason),
    ['check first', 'check second'],
  )
  await act('resolve', { id: issues[1].id, answer: 'Decline' })
  assert.deepEqual(primary.answers, [])
  assert.deepEqual(studio.answers, [[7, 'decline']])
  await act('resolve', { id: issues[0].id, answer: 'Allow once' })
  assert.deepEqual(primary.answers, [[7, 'accept']])
  counts(1, 1)
})

for (const cap of ['workspace', 'project']) {
  test('a reduced ' + cap + ' slot cap is enforced after bind until the occupied slot is free', async (t) => {
    const { c, p, act, counts, release, resume, tasks } = await launchDuringBind(t)
    await resume()
    counts(1, 0)
    if (cap === 'workspace') await act('workspaceCapacity', { limit: 1, expectedRevision: 0 })
    else await act('usageLimits', { concurrent: 1, turns: 0, peer: 0 })
    await release()
    counts(1, 0)
    assert.equal(tasks[1].status, 'queued')
    const worker = p.workers.find((w) => w.id === tasks[0].worker)
    await c.finish(p, worker, { id: worker.run.turn, status: 'completed' })
    await flush()
    counts(1, 1)
  })
}

test('mission allowance covers both profiles, including a connecting reservation', async (t) => {
  const { c, counts, release, resume, tasks } = await launchDuringBind(t, { turnLimit: 1 })
  await resume()
  counts(0, 0)
  await release()
  counts(0, 1)
  const { usage } = c.snapshot().projects[0]
  assert.deepEqual(
    usage.waits.map((w) => [w.task, w.kind]),
    [[tasks[0].id, 'mission']],
  )
  assert.equal(usage.missions[0].total, 1)
})

test('a ceiling set on the switched stage during bind prevents another start on retry', async (t) => {
  const { c, p, act, counts, release, resume, tasks } = await launchDuringBind(t)
  const { usage, tasks: stages } = c.snapshot().projects[0]
  const task = stages.find((s) => s.id === tasks[1].id)
  await act('usageCeiling', {
    root: 'task:' + task.id,
    nextLimit: 1,
    turnLimit: 0,
    total: 0,
    expectedRevision: usage.limitRevision,
    expectedAssignmentVersion: task.assignmentVersion,
    expectedWorker: task.worker,
  })
  await release()
  counts(0, 1)
  const worker = p.workers.find((w) => w.id === task.worker)
  await c.finish(p, worker, { id: worker.run.turn, status: 'interrupted' })
  await act('resume', { id: task.id, expectedAttemptId: tasks[1].attempts[0].id })
  await resume()
  counts(1, 1)
  assert.deepEqual(
    c.snapshot().projects[0].usage.waits.map((w) => [w.task, w.kind]),
    [[task.id, 'ceiling']],
  )
})

// Policy-off controls document current behavior, not a claim about what a provider accepts.
test('without an effort policy a changed catalogue does not revoke an explicit model override', async (t) => {
  const { studio, release, counts } = await launchDuringBind(t, { managed: false })
  studio.accountDefault = 'different'
  studio.models = [{ id: 'different', efforts: ['high'], defaultEffort: 'high' }]
  await release()
  counts(0, 1)
  assert.deepEqual([studio.starts[0].model, studio.starts[0].effort], ['docs', 'medium'])
})
