import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { recipientKey } from '../server/delegation-target.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const pin = (id, revision) => ({ id, revision })
const pins = (api = 1) => [pin('policy', 3), pin('api', api)]
const goal = { worker: 'Lead', title: 'Coordinate release', decisionRefs: pins() }

function fixture(t, { paused = true, restored } = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Decisions', '/fixture', 'main')
  project.workers = ['Lead', 'QA', 'Docs'].map((name) => ({
    id: name,
    name,
    role: name,
    codex: name,
    chat: [],
    lead: name === 'Lead',
    queuePaused: name === 'Docs' || (paused && name === 'QA'),
  }))
  // API predates explicit note revisions. Only two of these decisions are mandatory.
  project.notes = [
    { id: 'api', decision: true, text: 'Old contract', at: 1 },
    { id: 'policy', decision: true, revision: 3, text: 'Require rollback', at: 2 },
    { id: 'other', decision: true, revision: 1, text: 'Style guide', at: 3 },
  ]
  db.save(restored || project)
  const starts = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, args) => {
    assert.equal(method, 'turn/start')
    starts.push(args)
    return { turn: { id: id() } }
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  const [p] = c.projects
  const [lead] = p.workers
  const view = () => c.snapshot().projects[0]
  async function act(type, fields) {
    const result = await c.action({ type, key: id(), project: p.id, ...fields })
    await flush()
    return result
  }
  async function delegate(callId = id()) {
    let response
    client.answer = (_, result) => {
      response = result
    }
    await c.onRequest({
      id: id(),
      method: 'item/tool/call',
      params: {
        threadId: lead.codex,
        turnId: lead.run.turn,
        callId,
        tool: 'relay_delegate',
        arguments: { to: 'QA', goal: 'Verify release', context: 'API', expected: 'Report' },
      },
    })
    await flush()
    return response
  }
  async function finish(name) {
    const w = p.workers.find((w) => w.name === name)
    w.run.output = name + ' complete'
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const revise = (expectedRevision = 1) =>
    act('note', { id: 'api', expectedRevision, text: 'Contract ' + (expectedRevision + 1) })
  const confirm = (task, revision = 2) =>
    act('confirmDecision', {
      task: task.id,
      id: 'api',
      previousRevision: 1,
      revision,
      expectedAssignmentVersion: view().tasks.find((row) => row.id === task.id).assignmentVersion,
    })
  const team = () => c.agent(p, lead, 'relay_team', {})
  return { p, db, starts, view, act, delegate, finish, revise, confirm, team }
}

test('automatic children get independent exact decision pins and manual assignments keep their own scope', async (t) => {
  const { p, act, db, delegate } = fixture(t)
  const parent = await act('task', goal)
  assert.equal((await delegate()).success, true)
  await act('task', { parent, worker: 'Docs', title: 'Update guide' })
  await act('task', { parent, worker: 'Docs', title: 'Style review', decisionRefs: [pin('other', 1)] })
  const [lead, child, manual, scoped] = p.tasks
  assert.deepEqual(child.decisionRefs, pins())
  assert.notEqual(child.decisionRefs, lead.decisionRefs)
  child.decisionRefs.forEach((ref, i) => assert.notEqual(ref, lead.decisionRefs[i]))
  assert.deepEqual(manual.decisionRefs, [])
  assert.deepEqual(scoped.decisionRefs, [pin('other', 1)])
  assert.deepEqual(
    db.load()[0].tasks.map((task) => task.decisionRefs),
    [pins(), pins(), [], [pin('other', 1)]],
  )
})

test('the waiting child and the lead review each require their own explicit confirmation', async (t) => {
  const { p, act, delegate, starts, finish, revise, confirm, view } = fixture(t)
  await act('task', goal)
  assert.equal((await delegate()).success, true)
  const [lead, child] = p.tasks
  await finish('Lead')
  await revise()
  await act('pauseWorker', { worker: 'QA', paused: false, expectedRevision: 0 })
  assert.equal(child.status, 'waiting')
  assert.equal(starts.length, 1)
  assert.deepEqual(
    new Set(
      view()
        .issues.filter((i) => i.kind === 'decision change')
        .map((i) => i.task),
    ),
    new Set([lead.id, child.id]),
  )
  await confirm(child)
  assert.deepEqual(child.attempts[0].decisionRefs, pins(2))
  assert.deepEqual(lead.decisionRefs, pins())
  const body = groupText(starts[1].additionalContext)
  assert.match(body, /Required project decisions for this assignment: .*Contract 2/)
  assert.doesNotMatch(body, /Old contract/)
  await finish('QA')
  assert.equal(lead.status, 'waiting')
  assert.equal(starts.length, 2)
  await confirm(lead)
  assert.deepEqual(
    starts.map((s) => s.threadId),
    ['Lead', 'QA', 'Lead'],
  )
  assert.deepEqual(
    lead.attempts.map((a) => a.decisionRefs),
    [pins(), pins(2)],
  )
  assert.equal(JSON.parse(starts[2].additionalContext.relayActive.value).delegate, false)
  assert.equal((await delegate()).success, false)
  await finish('Lead')
  assert.equal(lead.status, 'completed')
})

test('a change during a child turn requires a current result review before the lead can resume', async (t) => {
  const { p, act, delegate, starts, finish, revise, confirm, view } = fixture(t, { paused: false })
  await act('task', goal)
  assert.equal((await delegate()).success, true)
  const [lead, child] = p.tasks
  await finish('Lead')
  await revise()
  await finish('QA')
  assert.equal(child.status, 'blocked')
  const review = () => view().issues.find((i) => i.kind === 'review' && i.task === child.id)
  const original = review()
  assert.deepEqual(original.reviewChanges, [pin('api', 2)])
  await revise(2)
  await confirm(lead, 3)
  const approval = { id: original.id, answer: 'Accept result' }
  await assert.rejects(act('resolve', { ...approval, reviewChanges: original.reviewChanges }), /changed/)
  assert.equal(starts.length, 2)
  await act('resolve', { ...approval, reviewChanges: review().reviewChanges })
  assert.equal(child.status, 'completed')
  assert.deepEqual(child.decisionRefs, pins())
  assert.deepEqual(child.attempts[0].decisionRefs, pins())
  assert.deepEqual(
    starts.map((s) => s.threadId),
    ['Lead', 'QA', 'Lead'],
  )
  assert.equal(JSON.parse(starts[2].additionalContext.relayActive.value).delegate, false)
})

test('an exact retry after a revision and restart confirms the original child without updating its pins', async (t) => {
  const f = fixture(t)
  const parent = await f.act('task', goal)
  const receipt = await f.delegate('original')
  assert.equal(receipt.success, true)
  await f.revise()
  assert.deepEqual(await f.delegate('original'), receipt)
  const next = fixture(t, { restored: f.db.load()[0] })
  await next.act('resume', { id: parent })
  assert.equal(next.starts.length, 0)
  const [lead, child] = next.p.tasks
  await next.confirm(lead)
  assert.deepEqual(await next.delegate('original'), receipt)
  assert.equal(next.p.tasks.length, 2)
  assert.deepEqual(lead.decisionRefs, pins(2))
  assert.deepEqual(child.decisionRefs, pins())
  assert.equal(child.status, 'waiting')
})

test('a developer can remove a withdrawn pin from one child without changing the parent', async (t) => {
  const { p, act, delegate, starts, view } = fixture(t)
  await act('task', goal)
  const receipt = await delegate('original')
  assert.equal(receipt.success, true)
  const [lead, child] = p.tasks
  await act('deleteNote', { id: 'api', expectedRevision: 1 })
  await act('pauseWorker', { worker: 'QA', paused: false, expectedRevision: 0 })
  const issue = view().issues.find((i) => i.kind === 'decision change' && i.task === child.id)
  assert.match(issue.reason, /withdrawn/)
  assert.equal(starts.length, 1)
  await act('editTask', {
    id: child.id,
    worker: child.worker,
    title: child.title,
    expectedAssignmentVersion: view().tasks.find((row) => row.id === child.id).assignmentVersion,
    expectedDecisionRefs: pins(),
    decisionRefs: [pin('policy', 3)],
  })
  assert.deepEqual(await delegate('original'), receipt)
  assert.equal(p.tasks.length, 2)
  assert.deepEqual(lead.decisionRefs, pins())
  assert.deepEqual(child.attempts[0].decisionRefs, [pin('policy', 3)])
  assert.doesNotMatch(groupText(starts[1].additionalContext), /Old contract/)
})

test('the lead must finish a stale turn and receive a reviewed revision before assigning new work', async (t) => {
  const { p, act, starts, view, team, revise, delegate, finish, confirm } = fixture(t)
  await act('task', {
    ...goal,
    delegation: { mode: 'shortlist', recipients: ['QA'], limit: 1 },
    expectedDelegates: [recipientKey(p, p.workers[1])],
  })
  const [lead] = p.tasks
  await revise()
  const roster = team()
  assert.equal(roster.delegate, false)
  assert.deepEqual(roster.delegation.eligible, [])
  assert.ok(roster.team.every((w) => !w.canDelegateTo))
  assert.equal((await delegate()).success, false)
  await assert.rejects(confirm(lead), /current state/)
  await finish('Lead')
  const review = view().issues.find((i) => i.kind === 'review' && i.task === lead.id)
  assert.match(review.reason, /v1 to v2/)
  await act('resolve', { id: review.id, revise: true, answer: 'Use the reviewed API.' })
  assert.equal(starts.length, 1)
  assert.equal(lead.status, 'waiting')
  await confirm(lead)
  assert.equal(starts.length, 2)
  assert.equal(team().delegate, true)
  assert.equal((await delegate()).success, true)
  assert.deepEqual(p.tasks[1].decisionRefs, pins(2))
  assert.equal(team().delegation.remaining, 0)
})

test('a manual copy submitted after a decision or lead turn changes cannot start stale work', async (t) => {
  const { act, view, revise, finish } = fixture(t)
  const parent = await act('task', goal)
  const project = view()
  const [lead, , docs] = project.workers
  const copy = {
    parent,
    worker: docs.id,
    title: 'Check examples',
    expectedParentAttempt: lead.run.key,
    expectedRecipient: recipientKey(project, docs),
    decisionRefs: project.tasks[0].decisionRefs,
  }
  await revise()
  await assert.rejects(act('task', copy), /decision changed/)
  await act('deleteNote', { id: 'api', expectedRevision: 2 })
  await assert.rejects(act('task', copy), /withdrawn/)
  assert.equal(view().tasks.length, 1)
  const partial = { ...copy, decisionRefs: [pin('policy', 3)] }
  await act('task', partial)
  assert.deepEqual(view().tasks[1].decisionRefs, partial.decisionRefs)
  await finish('Lead')
  await assert.rejects(act('task', partial), /turn changed/)
  assert.equal(view().tasks.length, 2)
})
