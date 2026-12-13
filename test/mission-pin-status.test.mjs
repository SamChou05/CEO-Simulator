import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/missions/missionPinStatus.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { missionPinStatus } = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))

const pin = (id, revision = 1) => ({ id, revision })
const note = (id, revision) => ({ id, revision, decision: true, text: 'Shared label' })
const inspect = (p) => missionPinStatus(p, 'run')
const group = (info, id) => info.groups.find((g) => g.id === id)
const row = (info, stage, id = 'policy') => group(info, id).rows.find((r) => r.stage === stage)
const taskPanel = (n) => ({ kind: 'task', id: 'task-' + n })
const editPanel = (n) => ({ ...taskPanel(n), tab: 'edit' })

function fixture(statuses = ['waiting']) {
  const tasks = statuses.map((status, i) => ({
    id: 'task-' + (i + 1),
    title: 'Same title',
    mission: 'run',
    step: 'step-' + (i + 1),
    worker: 'owner',
    status,
    deps: [],
    decisionRefs: [pin('policy')],
  }))
  const steps = tasks.map((t) => ({ id: t.step, task: t.id }))
  return {
    id: 'project',
    missions: [{ id: 'run', steps, decisionRefs: [pin('policy')] }],
    tasks,
    notes: [note('policy', 3), { ...note('old', 2), withdrawn: true }, note('added')],
    workers: [{ id: 'owner' }],
    issues: [],
  }
}

test('groups mixed revisions by decision ID and counts only distinct unfinished direct stages', () => {
  const p = fixture(['queued', 'waiting', 'completed', 'cancelled', 'working'])
  p.missions[0].decisionRefs.push(pin('old'))
  for (const t of p.tasks) t.decisionRefs.push(pin('old'))
  p.tasks[1].decisionRefs = [pin('policy', 3), pin('added')]
  p.tasks[1].deps.push('task-1')
  p.tasks[4].decisionRefs = [pin('policy', 2)]
  p.tasks.push({ ...p.tasks[0], id: 'delegate', parent: 'task-1', decisionRefs: [pin('external')] })
  p.tasks.reverse()
  const before = structuredClone(p)
  const info = inspect(p)
  assert.deepEqual(p, before)
  assert.equal(info.open, 3)
  assert.equal(info.affected, 2)
  assert.equal(group(info, 'old').affected, 1)
  assert.equal(group(info, 'policy').affected, 2)
  assert.equal(group(info, 'added').affected, 0)
  assert.deepEqual(info.unavailable, [])
  assert.deepEqual(info.groups.map((g) => g.id).sort(), ['added', 'old', 'policy'])
  assert.equal(group(info, 'policy').launchRevision, 1)
  assert.equal(group(info, 'policy').revision, 3)
  assert.equal(group(info, 'added').launchRevision, undefined)
  assert.equal(group(info, 'added').revision, 1)
  assert.equal(row(info, 1).state, 'changed')
  assert.equal(row(info, 1, 'old').state, 'withdrawn')
  assert.deepEqual(row(info, 1, 'old').panel, editPanel(1))
  assert.equal(row(info, 2, 'old').state, 'removed')
  assert.equal(row(info, 2, 'old').revision, undefined)
  assert.equal(row(info, 2).state, 'current')
  assert.equal(row(info, 5).revision, 2)
  assert.equal(row(info, 3).status, 'completed')
  assert.equal(row(info, 4).status, 'cancelled')
  for (const n of [3, 4]) assert.deepEqual(row(info, n, 'old').panel, taskPanel(n))
  // Outstanding stages were corrected. Historical pins still differ.
  for (const t of p.tasks) if (['task-1', 'task-5'].includes(t.id)) t.decisionRefs = [pin('policy', 3)]
  assert.equal(inspect(p).affected, 0)
})

test('missing or withdrawn decisions only route to edit when the stage is editable', () => {
  const p = fixture(['queued', 'waiting', 'failed', 'interrupted', 'queued', 'waiting', 'working', 'blocked'])
  p.workers[0].run = { task: 'task-5' }
  p.tasks[5].checkRuns = [{ status: 'running' }]
  for (const notes of [
    [],
    [note('policy', 3), note('policy', 4)],
    [{ ...note('policy', 3), decision: false }],
    [{ ...note('policy', 3), withdrawn: true }],
  ]) {
    p.notes = notes
    const info = inspect(p)
    assert.equal(info.affected, 8)
    assert.equal(row(info, 1).state, notes[0]?.withdrawn ? 'withdrawn' : 'missing')
    if (!notes[0]?.withdrawn) assert.equal(group(info, 'policy').text, undefined)
    for (const n of [1, 2, 3, 4]) assert.deepEqual(row(info, n).panel, editPanel(n))
    for (const n of [5, 6, 7, 8]) assert.deepEqual(row(info, n).panel, taskPanel(n))
  }
  p.notes = [note('policy', 3)]
  p.tasks[0].decisionRefs = [pin('policy', 4)]
  assert.equal(row(inspect(p), 1).state, 'missing')
  assert.deepEqual(row(inspect(p), 1).panel, editPanel(1))
  assert.deepEqual(row(inspect(p), 2).panel, taskPanel(2))
})

test('only an exact live result review can replace the individual task destination', () => {
  const p = fixture(['blocked'])
  p.tasks[0].decisionRefs.push(pin('added'), pin('old'), pin('gone'))
  const changes = [pin('policy', 3), pin('old', 2), pin('gone', 0)]
  const review = {
    id: 'review',
    kind: 'review',
    task: 'task-1',
    worker: 'owner',
    reviewChanges: changes,
  }
  p.issues = [review]
  const info = inspect(p)
  for (const ref of changes) assert.deepEqual(row(info, 1, ref.id).panel, { kind: 'issue', id: 'review' })
  assert.deepEqual(row(info, 1, 'added').panel, taskPanel(1))
  for (const issues of [
    [{ ...review, closed: 'Accept result' }],
    [{ ...review, reviewChanges: undefined }],
    [{ ...review, reviewChanges: changes.slice(0, 2) }],
    [{ ...review, reviewChanges: [...changes].reverse() }],
    [{ ...review, reviewChanges: [pin('policy', 2), ...changes.slice(1)] }],
    [{ ...review, task: 'other' }],
    [{ ...review, worker: 'other' }],
    [{ ...review, proposalId: 'proposal' }],
    [{ ...review, kind: 'question' }],
    [review, { ...review, id: 'also-live' }],
    [review, { ...review, task: 'other', closed: 'Closed' }],
    ...['budget:', 'task-check:', 'decision-change:', 'move-brief:'].map((prefix) => [
      { ...review, id: prefix + 'other' },
    ]),
  ]) {
    p.issues = issues
    assert.deepEqual(row(inspect(p), 1).panel, taskPanel(1))
  }
  p.issues = [review]
  p.workers.push({ ...p.workers[0] })
  assert.deepEqual(row(inspect(p), 1).panel, taskPanel(1))
  p.workers.pop()
  p.tasks[0].decisionRefs = [pin('policy', 3)]
  assert.deepEqual(row(inspect(p), 1).panel, taskPanel(1))
})

test('unavailable assignments and malformed pins cannot supply a label, impact or jump', () => {
  const p = fixture(Array(14).fill('waiting'))
  const { steps } = p.missions[0]
  steps[0].id = steps[1].id
  steps[2].task = steps[3].task
  p.missions.push({ id: 'other', steps: [steps[4]] })
  p.tasks.push({ ...p.tasks[5] })
  p.tasks[6].mission = 'other'
  p.tasks[7].step = 'other'
  p.tasks[8].decisionRefs = [pin('policy'), pin('policy', 2)]
  p.tasks[9].decisionRefs = [pin('policy', 0)]
  delete p.tasks[10].decisionRefs
  p.tasks[11].parent = 'other'
  p.tasks.splice(12, 1)
  const info = inspect(p)
  assert.deepEqual(
    [...info.unavailable].sort((a, b) => a - b),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
  )
  assert.equal(info.affected, 1)
  assert.deepEqual(
    group(info, 'policy').rows.map((r) => r.panel),
    [taskPanel(14)],
  )
  p.missions.push({ id: 'run', steps: [] })
  assert.equal(inspect(p), undefined)
})

test('new stage requirements remain visible on an unpinned launch, and an empty run stays quiet', () => {
  const p = fixture()
  delete p.missions[0].decisionRefs
  assert.equal(inspect(p).affected, 1)
  p.missions[0].decisionRefs = [pin('old'), pin('old')]
  const damaged = inspect(p)
  assert.equal(damaged.validLaunch, false)
  assert.equal(group(damaged, 'old'), undefined)
  assert.equal(row(damaged, 1).state, 'changed')
  delete p.missions[0].decisionRefs
  p.tasks[0].decisionRefs = []
  assert.equal(inspect(p), undefined)
  p.missions[0].decisionRefs = [pin('policy')]
  assert.equal(row(inspect(p), 1).state, 'removed')
  assert.equal(inspect(p).affected, 0)
})

test('a real launch follows one confirmation and one removal across restart, in submitted order', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const p = makeProject('Release', '/fixture', 'main')
  p.paused = true
  p.workers = [{ id: 'owner', name: 'Lee', role: 'Developer', chat: [] }]
  p.notes = [{ ...note('policy', 1), at: 1 }]
  store.save(p)
  const connect = () =>
    new Coordinator(store, new EventEmitter(), undefined, { observeCheckout: () => ({ dirty: false }) })
  const app = connect()
  const act = (type, data) => app.action({ type, project: p.id, key: id(), ...data })
  const current = () => app.snapshot().projects[0]
  await act('launchMission', {
    goal: 'Release',
    missionId: 'run',
    decisionRefs: [pin('policy')],
    steps: ['test', 'build'].map((step) => ({
      id: step,
      title: 'Release',
      worker: 'owner',
      deps: step === 'test' ? ['build'] : [],
    })),
  })
  assert.equal(inspect(current()).affected, 0)
  await act('note', { id: 'policy', expectedRevision: 1, text: 'Revised release policy' })
  const before = inspect(current())
  assert.equal(before.affected, 2)
  const [first, second] = group(before, 'policy').rows
  const task = (entry) => current().tasks.find((t) => t.id === entry.panel.id)
  assert.equal(task(first).step, 'test')
  await act('confirmDecision', {
    task: first.panel.id,
    id: 'policy',
    previousRevision: 1,
    revision: 2,
    expectedAssignmentVersion: task(first).assignmentVersion,
  })
  assert.equal(inspect(current()).affected, 1)
  await act('editTask', {
    id: second.panel.id,
    worker: 'owner',
    title: 'Build',
    decisionRefs: [],
    expectedDecisionRefs: [pin('policy')],
    expectedAssignmentVersion: task(second).assignmentVersion,
  })
  const restored = inspect(connect().snapshot().projects[0])
  assert.equal(restored.affected, 0)
  assert.equal(group(restored, 'policy').launchRevision, 1)
  assert.equal(row(restored, 1).revision, 2)
  assert.equal(row(restored, 2).state, 'removed')
})
