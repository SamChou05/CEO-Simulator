import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { requestDigest } from '../server/request-digest.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const ref = { task: 'design', proposal: 'plan', stage: 'verify' }
const worktree = { cwd: '/fixture/isolated', branch: 'codex/qa' }

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Guide', '/fixture/project', 'main')
  seed.workers = ['lead', 'author'].map((name) => ({
    id: name,
    name,
    role: 'Engineer',
    lead: name === 'lead',
    chat: [],
  }))
  seed.tasks.push({
    id: ref.task,
    worker: 'lead',
    title: 'Plan release',
    planOnly: true,
    review: true,
    deps: [],
    status: 'blocked',
    attempts: [{ id: 'attempt', worker: 'lead', status: 'completed', turn: 'turn', planning: true }],
    proposal: {
      id: ref.proposal,
      worker: 'lead',
      attempt: 'attempt',
      goal: 'Release',
      steps: [{ id: ref.stage, title: 'Review guide', worker: 'author', expected: 'Report', deps: [] }],
      specialist: {
        stage: ref.stage,
        name: 'Suggested',
        role: 'Reviewer',
        instructions: 'Draft only',
        reason: 'Additional review',
      },
    },
  })
  seed.issues.push({ id: 'review', task: ref.task, worker: 'lead', kind: 'review', proposalId: ref.proposal })
  db.save(seed)
  const gate = Promise.withResolvers()
  const prepareWorktree = t.mock.fn(() => gate.promise)
  const rpc = t.mock.fn(() => {
    throw new Error('Unexpected provider request')
  })
  const client = (name) =>
    Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      rpc,
      accountDefault: name,
      models: [{ id: name, efforts: ['medium', 'high', 'xhigh'] }],
    })
  const primary = client('Main')
  const other = client('Other')
  function boot() {
    const pool = new CodexPool([
      { id: 'default', name: 'Default', client: primary },
      { id: 'work', name: 'Work', client: other },
    ])
    return new Coordinator(db, pool, undefined, { prepareWorktree })
  }
  const c = boot()
  const [p] = c.projects
  const action = {
    type: 'worker',
    key: id(),
    project: p.id,
    specialistFor: { ...ref },
    name: 'Proofreader',
    role: 'Editor',
    instructions: 'Check spelling',
    skin: 2,
    receiveDelegation: false,
    lead: false,
    isolated: false,
    accountId: 'work',
    model: 'Other',
    effort: 'high',
  }
  const create = (patch = {}) => c.action({ ...action, ...patch })
  const decline = () =>
    c.action({ type: 'declineProposal', key: id(), project: p.id, task: ref.task, id: ref.proposal })
  t.after(() => assert.equal(rpc.mock.callCount(), 0))
  return { db, c, p, action, create, decline, boot, prepareWorktree, gate, other }
}

test('an explicit edited profile joins the team without changing or starting the reviewed plan', async (t) => {
  const { c, p, create, action, db, prepareWorktree } = fixture(t)
  const before = structuredClone(p.tasks)
  const workerId = await create()
  assert.equal(workerId, action.key)
  const saved = db.load()[0]
  const worker = saved.workers.at(-1)
  assert.deepEqual(worker.specialistFor, ref)
  assert.deepEqual(c.snapshot().projects[0].workers.at(-1).specialistFor, ref)
  for (const key of [
    'name',
    'role',
    'instructions',
    'lead',
    'skin',
    'receiveDelegation',
    'accountId',
    'model',
    'effort',
  ])
    assert.equal(worker[key], action[key], key)
  assert.equal(worker.codex, undefined)
  assert.deepEqual(worker.chat, [])
  assert.equal(saved.workers[0].lead, true)
  assert.equal(saved.issues[0].closed, undefined)
  assert.deepEqual(saved.tasks, before)
  assert.equal(saved.missions, undefined)
  assert.equal(prepareWorktree.mock.callCount(), 0)
  assert.doesNotMatch(JSON.stringify(saved.calls), /Check spelling|Draft only/)
})

test('two tabs and lost receipts recover exactly one isolated specialist across restart and decline', async (t) => {
  const { c, p, action, db, boot, prepareWorktree, gate, decline } = fixture(t)
  const first = { ...action, isolated: true }
  const second = { ...first, key: id() }
  const requests = [c.action(first), c.action(first), c.action(second)]
  await assert.rejects(c.action({ ...second, key: id(), name: 'Other' }), /preparing/)
  await assert.rejects(c.action({ ...first, role: 'Other' }), /specialist/)
  assert.equal(prepareWorktree.mock.callCount(), 1)
  gate.resolve(worktree)
  assert.deepEqual(await Promise.all(requests), [first.key, first.key, first.key])
  assert.equal(p.workers.length, 3)
  assert.equal(p.workers[2].cwd, worktree.cwd)
  assert.equal(p.workers[2].branch, worktree.branch)
  assert.equal(db.history(p).length, 2)
  await decline()
  await c.action({ type: 'archive', key: id(), project: p.id, id: first.key })
  const cold = boot()
  for (const retry of [first, second, { ...first, key: id() }])
    assert.equal(await cold.action(retry), first.key)
  await assert.rejects(cold.action({ ...first, key: id(), name: 'Duplicate' }), /already exists/)
  await assert.rejects(cold.action({ ...second, instructions: 'Changed' }), /specialist/)
  assert.equal(db.load()[0].workers.length, 3)
  assert.equal(prepareWorktree.mock.callCount(), 1)
})

test('only the worker action can accept an exact approved suggestion with normal account and model checks', async (t) => {
  const { c, p, create, prepareWorktree, action } = fixture(t)
  for (const patch of [
    { type: 'editWorker', id: 'lead' },
    { lead: true },
    { lead: 'false' },
    { fork: 'author' },
    { forkPoint: {} },
    { importId: 'thread' },
    { cwd: '/other' },
    { codex: 'real' },
    { specialistFor: null },
    { specialistFor: { ...ref, lead: true } },
    { specialistFor: { ...ref, stage: 'missing' } },
    { specialistFor: { ...ref, task: 'other' } },
    { specialistFor: { ...ref, proposal: 'old' } },
    { accountId: 'missing' },
    { model: 'Main' },
    { effort: 'unknown' },
    { effortPolicy: 'off' },
    { autoLaunch: true },
  ])
    await assert.rejects(create({ isolated: true, ...patch }), JSON.stringify(patch))
  assert.throws(() => c.agent(p, p.workers[0], 'relay_delegate', { specialistFor: ref }), /developer/)
  p.calls['action:' + action.key] = {
    profileRequest: requestDigest(action),
    profileAccount: 'work',
    result: 'old',
  }
  await assert.rejects(create(), /specialist/)
  assert.equal(prepareWorktree.mock.callCount(), 0)
  assert.equal(p.workers.length, 2)
})

test('stale, malformed or ambiguous pending reviews never allocate a checkout', async (t) => {
  const { p, create, prepareWorktree } = fixture(t)
  const [task] = p.tasks
  const plan = task.proposal
  const [lead, author] = p.workers
  for (const [obj, key, value] of [
    [p, 'demo', true],
    [task, 'planOnly', false],
    [task, 'status', 'completed'],
    [plan, 'mission', 'other'],
    [plan, 'declinedAt', 1],
    [plan, 'attempt', 'old'],
    [plan, 'worker', 'author'],
    [plan, 'specialist', null],
    [plan.specialist, 'stage', 'elsewhere'],
    [plan, 'steps', []],
    [task, 'attempts', []],
    [task.attempts[0], 'planning', false],
    [task.attempts[0], 'turn', undefined],
    [task.attempts[0], 'status', 'failed'],
    [p.issues[0], 'proposalId', 'stale'],
    [p.issues[0], 'closed', 'Declined'],
    [p, 'issues', [...p.issues, ...p.issues]],
    [lead, 'lead', false],
    [author, 'archived', true],
    [p, 'workers', [...p.workers, author]],
    [task, 'decisionRefs', [{ id: 'absent', revision: 1 }]],
  ]) {
    const prior = obj[key]
    obj[key] = value
    await assert.rejects(create({ isolated: true }), key)
    obj[key] = prior
  }
  assert.equal(prepareWorktree.mock.callCount(), 0)
})

for (const [label, change] of Object.entries({
  decline: ({ decline }) => decline(),
  suggestion: ({ p }) => {
    p.tasks[0].proposal.specialist.reason = 'Changed'
  },
  attempt: ({ p }) => {
    p.tasks[0].attempts[0].turn = 'later'
  },
  review: ({ p }) => {
    p.issues[0].id = 'other'
  },
  authority: ({ p }) => {
    p.workers[0].lead = false
  },
  'lead transfer and restoration': async ({ c, p }) => {
    for (const agentId of ['author', 'lead']) {
      const worker = p.workers.find((w) => w.id === agentId)
      await c.action({
        type: 'editWorker',
        key: id(),
        project: p.id,
        id: agentId,
        name: worker.name,
        role: worker.role,
        lead: true,
        expectedLeadId: p.workers.find((w) => w.lead).id,
      })
    }
    assert.equal(p.workers[0].lead, true)
  },
  stage: ({ p }) => {
    p.workers[1].role = 'Changed'
  },
  policy: ({ p }) => {
    p.effortPolicy = 'medium'
  },
  account: ({ other }) => {
    other.signedIn = false
  },
}))
  test('isolated registration rechecks ' + label + ' after preparing a checkout', async (t) => {
    const f = fixture(t)
    const request = f.create({ isolated: true })
    assert.equal(f.prepareWorktree.mock.callCount(), 1)
    await change(f)
    f.gate.resolve(worktree)
    await assert.rejects(request)
    assert.equal(f.p.workers.length, 2)
    assert.equal(f.p.calls['action:' + f.action.key], undefined)
    assert.equal(f.db.load()[0].workers.length, 2)
    assert.equal(f.c.preparing.has(f.p), false)
  })

test('an advisory specialist accepts other lead assignments only by explicit choice', async (t) => {
  for (const receiveDelegation of [undefined, true]) {
    const { create, db } = fixture(t)
    await create({ receiveDelegation })
    assert.equal(db.load()[0].workers.at(-1).receiveDelegation, receiveDelegation === true)
  }
})

test('a failed database write leaves no agent or approval and permits a retry', async (t) => {
  const { db, p, create, action } = fixture(t)
  db.db.exec(
    "CREATE TEMP TRIGGER fault BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT,'failed event'); END",
  )
  await assert.rejects(create(), /failed event/)
  assert.equal(p.workers.length, 2)
  assert.equal(p.calls['action:' + action.key], undefined)
  assert.equal(db.load()[0].workers.length, 2)
  db.db.exec('DROP TRIGGER fault')
  assert.equal(await create(), action.key)
  assert.equal(await create({ key: id() }), action.key)
  assert.equal(db.history(p).length, 1)
})

test('a specialist inherits non-lead effort policy and an explicit account, with no automatic launch', async (t) => {
  const { create, p, c } = fixture(t)
  p.effortPolicy = 'medium'
  const worker = await create({ effort: 'xhigh' })
  const [project] = c.snapshot().projects
  const specialist = project.workers.find((w) => w.id === worker)
  assert.equal(specialist.accountId, 'work')
  assert.deepEqual(specialist.nextSettings, { model: 'Other', effort: 'medium' })
  assert.equal(specialist.lead, false)
  assert.equal(specialist.run, undefined)
  assert.equal(project.tasks.length, 1)
  assert.equal(project.tasks[0].proposal.steps[0].worker, 'author')
})

test('failed checkout preparation releases the suggestion and preserves the original retry key', async (t) => {
  const { create, prepareWorktree, gate, action, p } = fixture(t)
  const first = create({ isolated: true })
  const second = create({ isolated: true, key: id() })
  gate.reject(new Error('Checkout failed'))
  await Promise.all([assert.rejects(first, /Checkout failed/), assert.rejects(second, /Checkout failed/)])
  assert.equal(p.workers.length, 2)
  prepareWorktree.mock.mockImplementation(async () => worktree)
  assert.equal(await create({ isolated: true }), action.key)
  assert.equal(prepareWorktree.mock.callCount(), 2)
  assert.equal(p.workers.length, 3)
})
