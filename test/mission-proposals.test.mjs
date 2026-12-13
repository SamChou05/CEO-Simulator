import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { launchMission } from '../server/missions/index.mjs'
import { declineProposal, parseProposal, proposalSchema } from '../server/missions/proposals.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

function plan() {
  return {
    goal: 'Provide a searchable catalogue',
    steps: [
      {
        id: 'ui',
        worker: 'web',
        title: 'Wire the search page',
        context: '',
        expected: 'Search shows matching products',
        files: 'src/search',
        review: true,
        deps: ['query'],
        codeDeps: ['query'],
      },
      {
        id: 'query',
        worker: 'api',
        title: 'Add product search',
        context: 'Use the catalogue index',
        expected: 'Search endpoints pass integration tests',
        files: '',
        review: false,
        deps: [],
        codeDeps: [],
      },
    ],
  }
}

function project() {
  const p = makeProject('Search', '/fixture', 'main')
  p.paused = true
  p.workers = [
    { id: 'lead', name: 'Planner', lead: true, chat: [] },
    { id: 'api', name: 'Backend', chat: [] },
    { id: 'web', name: 'Frontend', chat: [] },
    { id: 'old', name: 'Former', archived: true, chat: [] },
  ]
  p.tasks = [
    {
      id: 'design',
      title: 'Propose a plan',
      worker: 'lead',
      status: 'blocked',
      planOnly: true,
      deps: [],
      decisionRefs: [],
      attempts: [{ id: 'origin', worker: 'lead', turn: 'turn-1', status: 'completed' }],
    },
  ]
  return p
}

function fixture(t) {
  const p = project()
  const [task] = p.tasks
  task.proposal = parseProposal(p, task, 'origin', JSON.stringify(plan()))
  p.issues = [
    {
      id: 'review',
      kind: 'review',
      task: task.id,
      worker: task.worker,
      proposalId: task.proposal.id,
    },
  ]
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(p)
  const c = new Coordinator(db, new EventEmitter())
  const a = {
    type: 'launchMission',
    key: id(),
    project: p.id,
    missionId: id(),
    turnLimit: 4,
    proposal: { task: task.id, id: task.proposal.id },
    ...plan(),
  }
  return { c, p: c.projects[0], a, db }
}

test('strict output accepts only a bounded plan and assigns trusted source metadata', () => {
  const p = project()
  const before = structuredClone(p)
  for (const schema of [proposalSchema, proposalSchema.properties.steps.items]) {
    assert.equal(schema.type, 'object')
    assert.equal(schema.additionalProperties, false)
    assert.deepEqual(schema.required, Object.keys(schema.properties))
  }
  const {
    id: proposal,
    at,
    attempt,
    worker,
    ...draft
  } = parseProposal(p, p.tasks[0], 'origin', JSON.stringify(plan()))
  assert.ok(proposal && Number.isSafeInteger(at))
  assert.equal(attempt, 'origin')
  assert.equal(worker, 'lead')
  assert.deepEqual(draft, plan())
  assert.deepEqual(p, before)
})

test('generated data cannot add actions, omit fields, spoof owners or smuggle an invalid graph', () => {
  const p = project()
  const parse = (value) => parseProposal(p, p.tasks[0], 'origin', JSON.stringify(value))
  for (const step of [false, true]) {
    for (const key of Object.keys(step ? plan().steps[0] : plan())) {
      const data = plan()
      delete (step ? data.steps[0] : data)[key]
      assert.throws(() => parse(data), /missing or unapproved/, key)
    }
  }
  for (const patch of [
    { command: 'run' },
    { turnLimit: 7 },
    { policy: 'anything' },
    { id: 'forged' },
    { goal: ' ' },
    { goal: 'x'.repeat(4001) },
    { steps: [] },
    { steps: Array.from({ length: 13 }, (_, i) => ({ ...plan().steps[1], id: String(i) })) },
  ])
    assert.throws(() => parse({ ...plan(), ...patch }), Error, JSON.stringify(patch))
  for (const patch of [
    { command: 'run' },
    { github: {} },
    { requireCheck: true },
    { worker: 'Backend' },
    { worker: 'unknown' },
    { worker: 'old' },
    { worker: ' web' },
    { id: 'query' },
    { id: 'not:an:id' },
    { title: ' ' },
    { expected: '\t' },
    { title: 'x'.repeat(501) },
    { files: 'x'.repeat(2001) },
    { context: 'x'.repeat(4001) },
    { expected: 'x'.repeat(2001) },
    { files: [] },
    { review: 'false' },
    { deps: ['missing'], codeDeps: [] },
    { deps: ['query', 'query'] },
    { codeDeps: ['query', 'query'] },
    { deps: [] },
    { deps: ['ui'], codeDeps: [] },
  ]) {
    const data = plan()
    Object.assign(data.steps[0], patch)
    assert.throws(() => parse(data), Error, JSON.stringify(patch))
  }
  const cycle = plan()
  cycle.steps[1].deps = ['ui']
  assert.throws(() => parse(cycle), /circular/)
  assert.throws(() => parseProposal(p, p.tasks[0], 'origin', 'not json'), /valid JSON/)
  assert.throws(() => parseProposal(p, p.tasks[0], 'origin', '♦'.repeat(24000)), /64 KiB/)
  assert.throws(() => parseProposal(p, p.tasks[0], '', JSON.stringify(plan())), /attempt/)
  p.workers.push({ ...p.workers[1] })
  assert.throws(() => parse(plan()), /worker IDs/)
})

test('launch saves the review, origin and mission graph together before any scheduling', (t) => {
  const { db, c, p, a } = fixture(t)
  const original = structuredClone(p.tasks[0].proposal)
  p.issues.push({ ...p.issues[0], id: 'old', closed: 'Superseded' })
  p.tasks.push({ id: 'after', title: 'Read plan', worker: 'lead', deps: ['design'], status: 'waiting' })
  const saves = t.mock.method(db, 'save')
  const pump = t.mock.method(c, 'pump', () => {
    assert.equal(saves.mock.callCount(), 1)
    const [stored] = db.load()
    const [mission] = stored.missions
    assert.deepEqual(mission.proposal, a.proposal)
    assert.equal(mission.turnLimit, 4)
    assert.equal(mission.proposalEdited, false)
    assert.equal(stored.issues[0].closed, 'Mission launched')
    assert.equal(stored.issues[1].closed, 'Superseded')
    const [source, dependent] = stored.tasks
    assert.equal(source.status, 'completed')
    assert.deepEqual(source.proposal, { ...original, mission: a.missionId })
    assert.equal(dependent.status, 'queued')
    const [ui, query] = mission.steps.map(({ task }) => stored.tasks.find((x) => x.id === task))
    assert.deepEqual(ui.deps, [query.id])
    assert.deepEqual(ui.codeDeps, [query.id])
    assert.equal(ui.review, true)
    assert.equal(ui.worker, 'web')
    assert.equal(query.worker, 'api')
    assert.equal(query.review, false)
    assert.equal(query.status, 'queued')
    assert.equal(ui.status, 'waiting')
    assert.ok(db.history(p).some((e) => e.kind === 'decision' && e.ref === 'review'))
  })
  assert.equal(launchMission(p, a, c), a.missionId)
  assert.equal(pump.mock.callCount(), 1)
})

test('a conflicting dependent stage account preserves the proposal review and prevents partial launch', async (t) => {
  const { db, p, a } = fixture(t)
  p.workers.find((w) => w.id === 'web').accountId = 'studio'
  db.save(p)
  const connect = (profile) =>
    new Coordinator(
      db,
      new CodexPool([
        { id: 'default', name: 'Default', client: new EventEmitter() },
        { id: 'studio', name: 'Studio', client: Object.assign(new EventEmitter(), profile) },
      ]),
    )
  const view = connect({ online: true, signedIn: true }).snapshot().projects[0]
  a.expectedAssignmentVersion = view.tasks[0].assignmentVersion
  a.expectedOwners = a.steps.map(({ worker }) => ({
    id: worker,
    version: view.workers.find((w) => w.id === worker).missionVersion,
  }))
  const pending = db.load()
  for (const [profile, reason, thread] of [
    [{ online: true, signedIn: true, accountChanged: true }, /sign-in changed/i],
    [{ provider: 'claude' }, /provider/i],
    [{ online: true, signedIn: true }, /thread account/i, id()],
  ]) {
    const c = connect(profile)
    // A native thread handle belongs to Default, not Studio.
    if (thread) c.projects[0].workers.find((w) => w.id === 'web').codex = thread
    const pump = t.mock.method(c, 'pump')
    await assert.rejects(c.action(a), reason)
    assert.deepEqual(db.load(), pending)
    assert.equal(pump.mock.callCount(), 0)
  }
  // A disconnected profile can still queue. Identity changes after commit
  // must not invalidate a retry with the original mission ID.
  assert.equal(await connect({ online: false }).action(a), a.missionId)
  const [committed] = db.load()
  assert.equal(committed.issues[0].closed, 'Mission launched')
  assert.equal(await connect({ accountChanged: true }).action({ ...a, key: id() }), a.missionId)
  const [retried] = db.load()
  assert.deepEqual(retried.tasks, committed.tasks)
  assert.deepEqual(retried.missions, committed.missions)
})

test('changing an unavailable owner, goal or stage keeps the original proposal and records edits', (t) => {
  const { c, p, a } = fixture(t)
  const original = structuredClone(p.tasks[0].proposal)
  p.workers[2].archived = true
  assert.throws(() => launchMission(p, a, c), /active thread/)
  a.steps[0].worker = 'lead'
  a.steps[0].title = 'Verify the endpoint'
  a.goal = 'Implement server-side search'
  launchMission(p, a, c)
  assert.equal(p.missions[0].proposalEdited, true)
  assert.equal(p.missions[0].goal, a.goal)
  assert.equal(p.tasks.find((t) => t.step === 'ui').worker, 'lead')
  a.steps[0].deps.length = 0
  assert.deepEqual(p.tasks[0].proposal, { ...original, mission: a.missionId })
})

test('launch and decline both reject a stale review, a different project, or a live owner', (t) => {
  const { c, p, a, db } = fixture(t)
  const saves = t.mock.method(db, 'save')
  const pump = t.mock.method(c, 'pump')
  const reject = (project, action) => {
    const before = structuredClone(project)
    assert.throws(() => launchMission(project, action, c))
    assert.throws(() => declineProposal(project, { project: action.project, ...action.proposal }, c))
    assert.deepEqual(project, before)
  }
  reject(p, { ...a, project: id() })
  reject(p, { ...a, proposal: { ...a.proposal, id: id() } })
  reject(p, { ...a, proposal: { ...a.proposal, task: id() } })
  assert.throws(() => launchMission(p, { ...a, proposal: { ...a.proposal, extra: true } }, c))
  for (const modify of [
    (s) => (s.tasks[0].status = 'completed'),
    (s) => (s.tasks[0].planOnly = false),
    (s) => (s.tasks[0].proposal.mission = 'prior'),
    (s) => (s.tasks[0].proposal.declinedAt = 1),
    (s) => (s.tasks[0].proposal.worker = 'web'),
    (s) => s.tasks[0].attempts.push({ id: 'retry', worker: 'lead' }),
    (s) => (s.issues.length = 0),
    (s) => (s.issues[0].closed = 'Declined proposal'),
    (s) => (s.issues[0].kind = 'approval'),
    (s) => (s.issues[0].worker = 'api'),
    (s) => (s.issues[0].proposalId = id()),
    (s) => s.issues.push({ ...s.issues[0], id: id() }),
    (s) => (s.workers[0].run = { task: 'design' }),
    (s) => (s.workers[0].archived = true),
  ]) {
    const copy = structuredClone(p)
    modify(copy)
    reject(copy, a)
  }
  c.archiving.add(p.workers[0])
  reject(p, a)
  assert.equal(saves.mock.callCount(), 0)
  assert.equal(pump.mock.callCount(), 0)
})

test('live proposal reviews explain only the actions possible for the current decision state', (t) => {
  const { c, p } = fixture(t)
  const task = p.tasks[0]
  task.expected = 'Ordinary result instructions'
  task.decisionRefs = [{ id: 'scope', revision: 1 }]
  const reason = () => c.snapshot().projects[0].issues.find((i) => i.id === 'review').reason
  assert.match(reason(), /Decline this proposal/)
  p.notes.push({ id: 'scope', decision: true, revision: 2, text: 'Use a local index' })
  assert.match(reason(), /Confirm the current versions/)
  task.decisionRefs[0].revision = 2
  assert.match(reason(), /stages and owners/)
  p.notes[0].withdrawn = true
  assert.match(reason(), /withdrawn/)
  assert.doesNotMatch(reason(), /Edit the task|Ordinary result/)
  assert.equal(p.issues[0].reason, undefined)
})

test('review cannot approve a changed, missing or withdrawn decision even with an override', (t) => {
  const { c, p, a } = fixture(t)
  p.tasks[0].decisionRefs = [{ id: 'scope', revision: 1 }]
  a.reviewChanges = [{ id: 'scope', revision: 2 }]
  assert.throws(() => launchMission(p, a, c), /decision changed/)
  p.notes.push({ id: 'scope', decision: true, revision: 2, text: 'Use a local index' })
  assert.throws(() => launchMission(p, a, c), /decision changed/)
  p.tasks[0].decisionRefs[0].revision = 2
  p.notes[0].withdrawn = true
  assert.throws(() => launchMission(p, a, c), /decision changed/)
  p.notes[0].withdrawn = false
  assert.equal(launchMission(p, a, c), a.missionId)
})

test('a delayed proposal launch cannot inherit a newer confirmed decision across restart', async (t) => {
  const { db, c, p, a } = fixture(t)
  p.tasks[0].decisionRefs = [{ id: 'scope', revision: 1 }]
  p.notes = [{ id: 'scope', decision: true, revision: 1, text: 'Use catalogue v1', at: 1 }]
  db.save(p)
  const version = (relay) => relay.snapshot().projects[0].tasks[0].assignmentVersion
  const delayed = { ...a, expectedAssignmentVersion: version(c) }
  await c.action({
    type: 'note',
    key: id(),
    project: p.id,
    id: 'scope',
    expectedRevision: 1,
    text: 'Use catalogue v2',
  })
  await c.action({
    type: 'confirmDecision',
    expectedAssignmentVersion: version(c),
    key: id(),
    project: p.id,
    task: 'design',
    id: 'scope',
    previousRevision: 1,
    revision: 2,
  })

  const restored = new Coordinator(db, new EventEmitter())
  assert.notEqual(version(restored), delayed.expectedAssignmentVersion)
  await assert.rejects(restored.action(delayed), /assignment changed/i)
  const [stored] = db.load()
  assert.equal(stored.tasks.length, 1)
  assert.equal(stored.issues[0].closed, undefined)
  assert.equal(stored.missions, undefined)
  const fresh = { ...a, key: id(), expectedAssignmentVersion: version(restored) }
  assert.equal(await restored.action(fresh), a.missionId)
  // The original request was rejected. After a successful launch, its
  // identical workflow must still resolve to the committed receipt.
  const retry = new Coordinator(db, new EventEmitter())
  assert.equal(await retry.action({ ...delayed, key: id() }), a.missionId)
  assert.equal(db.history(p).filter((e) => e.kind === 'mission').length, 1)
})

test('declining releases a stale review without accepting its decisions or authorizing any work', (t) => {
  const { c, p, a, db } = fixture(t)
  p.tasks[0].decisionRefs = [{ id: 'missing', revision: 1 }]
  const original = structuredClone(p.tasks[0].proposal)
  const pump = t.mock.method(c, 'pump')
  assert.equal(declineProposal(p, a.proposal, c), a.proposal.task)
  assert.equal(pump.mock.callCount(), 1)
  const [stored] = db.load()
  const [task] = stored.tasks
  assert.equal(task.status, 'cancelled')
  assert.equal(stored.tasks.length, 1)
  assert.equal(stored.missions, undefined)
  assert.equal(stored.issues[0].closed, 'Declined proposal')
  assert.ok(Number.isSafeInteger(task.proposal.declinedAt))
  assert.deepEqual(task.proposal, { ...original, declinedAt: task.proposal.declinedAt })
  assert.equal(db.history(p)[0].ref, 'review')
  const restored = new Coordinator(db, new EventEmitter())
  assert.throws(() => declineProposal(restored.projects[0], a.proposal, restored))
  assert.throws(() => launchMission(restored.projects[0], a, restored))
})

test('a failed SQLite history write restores scheduling, open review and proposal for a clean retry', (t) => {
  for (const operation of ['launch', 'decline']) {
    const { db, c, p, a } = fixture(t)
    p.peerGuards = [{ from: 'api', to: 'web', times: [1] }]
    p.tasks.push({ id: 'after', title: 'Read plan', worker: 'lead', deps: ['design'], status: 'waiting' })
    db.save(p)
    const before = structuredClone(p)
    const pump = t.mock.method(c, 'pump')
    const apply = () => (operation === 'launch' ? launchMission(p, a, c) : declineProposal(p, a.proposal, c))
    db.db.exec(
      "CREATE TRIGGER fail BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT, 'simulated failure'); END",
    )
    assert.throws(apply, /simulated failure/)
    assert.deepEqual(p, before)
    assert.deepEqual(db.load(), [before])
    assert.deepEqual(db.history(p), [])
    assert.equal(pump.mock.callCount(), 0)
    db.db.exec('DROP TRIGGER fail')
    apply()
    assert.equal(pump.mock.callCount(), 1)
    assert.equal(p.tasks[0].status, operation === 'launch' ? 'completed' : 'cancelled')
  }
})

test('concurrent launches and restart retries create one mission and bind its digest to the source', async (t) => {
  const { db, c, p, a } = fixture(t)
  const pump = t.mock.method(c, 'pump')
  const retry = { ...a, key: id() }
  const second = { ...a, key: id(), missionId: id() }
  const calls = await Promise.allSettled([a, a, retry, second].map((x) => c.action(x)))
  assert.deepEqual(
    calls.slice(0, 3).map((x) => x.value),
    [a.missionId, a.missionId, a.missionId],
  )
  assert.equal(calls[3].status, 'rejected')
  assert.throws(() => declineProposal(p, a.proposal, c), /no longer awaiting review/)
  assert.equal(pump.mock.callCount(), 1)
  assert.equal(p.tasks.length, 3)
  const restored = new Coordinator(db, new EventEmitter())
  const secondPump = t.mock.method(restored, 'pump')
  assert.equal(await restored.action({ ...a, key: id() }), a.missionId)
  for (const patch of [
    { proposal: undefined },
    { proposal: { task: 'design', id: id() } },
    { goal: 'New goal' },
    { turnLimit: 8 },
  ])
    await assert.rejects(restored.action({ ...a, ...patch, key: id() }), /different plan/)
  await assert.rejects(restored.action(second), /no longer awaiting review/)
  assert.equal(secondPump.mock.callCount(), 0)
  assert.equal(db.history(p).filter((e) => e.kind === 'decision').length, 1)
  assert.equal(db.history(p).filter((e) => e.kind === 'mission').length, 1)
})

test('a mission without a proposal still accepts legacy retry digests', (t) => {
  const { p, c, a } = fixture(t)
  const steps = a.steps.map(({ id, title, worker, context, files, expected, review, deps, codeDeps }) => ({
    id,
    title,
    worker,
    context,
    files,
    expected,
    review,
    deps,
    codeDeps,
  }))
  for (const limit of [{}, { turnLimit: 4 }]) {
    const digest = createHash('sha256')
      .update(JSON.stringify({ goal: a.goal, steps, ...limit }))
      .digest('hex')
    p.missions = [{ id: a.missionId, digest }]
    const retry = { ...a, turnLimit: 0, ...limit }
    assert.equal(launchMission(p, { ...retry, proposal: undefined }, c), a.missionId)
    assert.throws(() => launchMission(p, retry, c), /different plan/)
  }
})
