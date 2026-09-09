import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { missionVersion } from '../server/missions/authority.mjs'
import { parseProposal } from '../server/missions/proposals.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const api = { id: 'api', name: 'Bo', role: 'Developer' }
const peer = { id: 'peer', name: 'Cy', role: 'Tester' }
const plan = {
  goal: 'Verify release',
  steps: [
    {
      id: 'test',
      worker: 'api',
      title: 'Exercise the new API',
      context: '',
      files: '',
      expected: 'Tests pass',
      review: true,
      deps: [],
      codeDeps: [],
    },
  ],
}

function fixture(t, proposal = false) {
  const p = makeProject('Release', '/fixture', 'main')
  p.paused = true
  p.workers = [
    { id: 'lead', name: 'Ada', role: 'Planner', lead: true, chat: [] },
    { ...api, chat: [] },
    { ...peer, chat: [], receiveDelegation: false },
  ]
  if (proposal) {
    const task = {
      id: 'plan',
      worker: 'lead',
      title: 'Plan release',
      planOnly: true,
      status: 'blocked',
      deps: [],
      attempts: [{ id: 'origin', worker: 'lead', status: 'completed' }],
    }
    task.proposal = parseProposal(p, task, 'origin', JSON.stringify(plan))
    p.tasks.push(task)
    p.issues.push({
      id: 'review',
      kind: 'review',
      task: task.id,
      worker: 'lead',
      proposalId: task.proposal.id,
    })
  }
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(p)
  const connect = () => {
    const client = new EventEmitter()
    client.accountDefault = 'Base'
    client.models = ['Base', 'Other'].map((id) => ({ id, efforts: ['low', 'high'] }))
    return new Coordinator(db, client)
  }
  let relay = connect()
  const view = () => relay.snapshot().projects[0]
  const act = (type, data) => relay.action({ type, key: id(), project: p.id, ...data })
  const owners = (...ids) =>
    ids.map((id) => ({ id, version: view().workers.find((w) => w.id === id).missionVersion }))
  return {
    act,
    view,
    owners,
    restart() {
      relay = connect()
    },
    launch: (data) => act('launchMission', data),
    saved: () => db.load()[0],
  }
}

test('a changed lead grant invalidates proposal review even when the planning assignment is unchanged', async (t) => {
  const f = fixture(t, true)
  const [task] = f.view().tasks
  const request = {
    ...plan,
    missionId: id(),
    proposal: { task: task.id, id: task.proposal.id },
    expectedAssignmentVersion: task.assignmentVersion,
    expectedOwners: f.owners('api'),
  }
  await f.act('editWorker', { ...api, lead: true, expectedLeadId: 'lead' })
  f.restart()
  assert.equal(f.view().tasks[0].assignmentVersion, request.expectedAssignmentVersion)
  const pending = f.saved()
  await assert.rejects(f.launch(request), /agent/i)
  assert.deepEqual(f.saved(), pending)
  const reviewed = { ...request, expectedOwners: f.owners('api') }
  assert.equal(await f.launch(reviewed), request.missionId)
  assert.equal(f.saved().tasks[0].proposal.mission, request.missionId)

  // A lost response can be retried with a new transport key, even after the
  // owner changes again. Review versions are preconditions, not plan identity.
  await f.act('workerGoal', { worker: 'api', text: 'Check refunds', expectedRevision: 0 })
  f.restart()
  assert.equal(await f.launch(reviewed), request.missionId)
  assert.equal(await f.launch({ ...reviewed, expectedOwners: f.owners('api') }), request.missionId)
  assert.equal(f.saved().missions.length, 1)
  assert.equal(f.saved().tasks.length, 2)
})

for (const [field, action, data] of [
  ['name', 'editWorker', { ...api, name: 'Bea' }],
  ['role', 'editWorker', { ...api, role: 'Reviewer' }],
  ['instructions', 'editWorker', { ...api, instructions: 'Use the staging environment' }],
  ['model', 'editWorker', { ...api, model: 'Other' }],
  ['effort', 'editWorker', { ...api, effort: 'high' }],
  ['goal', 'workerGoal', { worker: 'api', text: 'Include refunds', expectedRevision: 0 }],
  ['inherited model', 'limits', { workerLimit: 0, model: 'Other' }],
  ['inherited effort', 'limits', { workerLimit: 0, effort: 'high' }],
]) {
  test('manual launch rechecks the owner’s ' + field, async (t) => {
    const f = fixture(t)
    const request = { ...plan, missionId: id(), expectedOwners: f.owners('api') }
    await f.act(action, data)
    await assert.rejects(f.launch(request), /agent/i)
    assert.equal(f.saved().tasks.length, 0)
    assert.equal(await f.launch({ ...request, expectedOwners: f.owners('api') }), request.missionId)
  })
}

test('only a lead stage is affected when another agent opts into delegation or creation is enabled', async (t) => {
  const f = fixture(t)
  const lead = () => ({
    ...plan,
    missionId: id(),
    steps: [{ ...plan.steps[0], worker: 'lead' }],
    expectedOwners: f.owners('lead'),
  })
  const ordinary = { ...plan, missionId: id(), expectedOwners: f.owners('api') }
  const beforeOptIn = lead()
  await f.act('editWorker', { ...peer, receiveDelegation: true })
  await assert.rejects(f.launch(beforeOptIn), /agent/i)
  const beforeRecipientEdit = lead()
  await f.act('editWorker', { ...peer, role: 'Auditor' })
  await assert.rejects(f.launch(beforeRecipientEdit), /agent/i)
  const beforeReview = lead()
  await f.act('limits', { workerLimit: 0, defaultReview: true })
  await assert.rejects(f.launch(beforeReview), /agent/i)
  const beforeCreation = lead()
  await f.act('limits', { workerLimit: 4 })
  await assert.rejects(f.launch(beforeCreation), /agent/i)
  assert.equal(await f.launch(ordinary), ordinary.missionId)
})

test('review stays valid across unrelated edits, queue changes and overridden project defaults', async (t) => {
  const f = fixture(t)
  await f.act('editWorker', { ...api, model: 'Other', effort: 'high' })
  const request = { ...plan, missionId: id(), expectedOwners: f.owners('api') }
  await f.act('editWorker', { ...api, skin: 4 })
  await f.act('workerGoal', { worker: 'peer', text: 'Focus on search', expectedRevision: 0 })
  await f.act('pauseWorker', { worker: 'api', paused: true, expectedRevision: 0 })
  await f.act('limits', { model: 'Base', effort: 'low', workerLimit: 0 })
  assert.equal(await f.launch(request), request.missionId)
})

test('a lead reviews newly delegated agents on its own account independently of its model override', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Release', '/fixture', 'main')
  const lead = { ...api, chat: [], lead: true, accountId: 'work', model: 'Planner' }
  Object.assign(p, { paused: true, workerLimit: 2, workers: [lead] })
  db.save(p)
  const client = (accountDefault, models) =>
    Object.assign(new EventEmitter(), { online: true, signedIn: true, accountDefault, models })
  const primary = client('Base', [{ id: 'Base' }, { id: 'Other' }])
  const work = client('Studio', [{ id: 'Planner' }, { id: 'Studio' }, { id: 'Builder' }])
  const c = new Coordinator(
    db,
    new CodexPool([
      { id: 'default', name: 'Default', client: primary },
      { id: 'work', name: 'Work', client: work },
    ]),
  )
  const owner = () => c.snapshot().projects[0].workers[0]
  const reviewed = owner()
  const launch = (version) =>
    c.action({
      type: 'launchMission',
      key: id(),
      project: p.id,
      missionId: 'release',
      ...plan,
      expectedOwners: [{ id: lead.id, version }],
    })
  primary.accountDefault = 'Other'
  assert.equal(owner().missionVersion, reviewed.missionVersion)
  work.accountDefault = 'Builder'
  assert.deepEqual(owner().nextSettings, reviewed.nextSettings)
  await assert.rejects(launch(reviewed.missionVersion), /Agent settings changed/)
  assert.equal(db.load()[0].tasks.length, 0)
  assert.equal(await launch(owner().missionVersion), 'release')
})

test('review distinguishes owner and recipient accounts with identical models and preserves Default', () => {
  const p = { id: 'project', workers: [api, peer], workerLimit: 0 }
  const lead = { ...api, lead: true }
  const version = (w, recipient = peer) => missionVersion({ ...p, workers: [w, recipient] }, w, {})
  assert.equal(version(api), version({ ...api, accountId: 'default' }))
  assert.notEqual(version(api), version({ ...api, accountId: 'work' }))
  assert.equal(version(lead), version(lead, { ...peer, accountId: 'default' }))
  assert.notEqual(version(lead), version(lead, { ...peer, accountId: 'work' }))
})

test('manual expectations must cover exactly the distinct owners, while older clients may omit them', async (t) => {
  const f = fixture(t)
  const request = {
    ...plan,
    missionId: id(),
    steps: [
      plan.steps[0],
      { ...plan.steps[0], id: 'again' },
      { ...plan.steps[0], id: 'last', worker: 'lead' },
    ],
  }
  const [a, b, extra] = f.owners('api', 'lead', 'peer')
  assert.ok(a.version && b.version && a.version !== b.version)
  for (const expectedOwners of [
    null,
    {},
    [],
    [a],
    [a, a],
    [a, b, extra],
    [a, b, b],
    [null, b],
    [{ id: a.id }, b],
    [{ ...a, version: b.version }, b],
  ])
    await assert.rejects(f.launch({ ...request, expectedOwners }), /agent/i)
  assert.equal(f.saved().tasks.length, 0)
  assert.equal(await f.launch({ ...request, expectedOwners: [b, a] }), request.missionId)
  const legacy = { ...plan, missionId: id() }
  assert.equal(await f.launch(legacy), legacy.missionId)
})
