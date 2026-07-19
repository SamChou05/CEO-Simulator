import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { newTask } from '../server/assignments.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { evidenceWire, taskEvidence } from '../server/evidence.mjs'
import { normalizePlan } from '../server/missions/index.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { answerScope, decisionGroups } from '../src/attention/decisions.mjs'

const evidence = { kind: 'result', text: '  reviewed <line>\r\n', edited: false }
const handoff = {
  source: {
    project: 'project-a',
    task: 'upstream',
    worker: 'upstream-agent',
    attempt: 'attempt',
    version: 'a'.repeat(32),
    digest: 'b'.repeat(64),
    start: 4,
    end: 4 + evidence.text.length,
  },
  to: 'recipient',
  at: 1,
  intent: 'intent',
  hash: 'c'.repeat(64),
}
function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Target', '/fixture/target', 'main')
  p.paused = true
  p.workers = [
    { id: 'recipient', name: 'Sam', chat: [] },
    { id: 'other', name: 'Riley', chat: [] },
  ]
  for (const worker of p.workers) {
    const task = newTask(p, worker, { title: 'Test', worker: worker.id })
    p.tasks.push(task)
  }
  Object.assign(p.tasks[0], { evidence, handoff })
  db.save(p)
  const c = new Coordinator(db, new EventEmitter())
  const project = c.projects.find((x) => x.id === p.id)
  const [bound, ordinary] = project.tasks
  const act = (type, body) => c.action({ key: id(), project: p.id, type, ...body })
  return { c, act, project, bound, ordinary }
}

test('only a reviewed transfer creates result provenance in a destination project', async (t) => {
  const { act, project, ordinary } = fixture(t)
  const input = { title: 'Forgery', worker: 'other' }
  const before = structuredClone(project.tasks)
  for (const extra of [{ evidence }, { handoff }, { evidence, handoff }]) {
    await assert.rejects(act('task', { ...input, ...extra }), /source task/)
    await assert.rejects(act('editTask', { ...input, id: ordinary.id, ...extra }), /bound to its recipient/)
  }
  assert.deepEqual(project.tasks, before)
  const step = { id: 'step', ...input, deps: [], expected: 'Test', evidence, handoff }
  assert.throws(() => normalizePlan({ goal: 'Example', steps: [step] }), /result|reference|handoff/i)
  assert.deepEqual(taskEvidence({ ...evidence, handoff }), evidence)
  assert.throws(() => taskEvidence({ ...evidence, edited: true }))
  assert.deepEqual(JSON.parse(evidenceWire({ ...evidence, handoff })), [{ id: 'E1', ...evidence }])
})

test('changing instructions preserves the reviewed result, and reassignment fails before interruption', async (t) => {
  const { c, project, act, bound } = fixture(t)
  const input = { id: bound.id, worker: bound.worker, title: 'Adjusted goal' }
  for (const extra of [
    { worker: 'other' },
    { worker: 'Sam' },
    { handoff },
    { evidence: null },
    { evidence: { ...evidence, text: 'Different' } },
    { evidence: { ...evidence, kind: 'files' } },
  ])
    await assert.rejects(act('editTask', { ...input, ...extra }), /bound to its recipient/)
  await act('editTask', { ...input, evidence })
  await act('editTask', { ...input, title: 'Latest goal' })
  assert.equal(bound.title, 'Latest goal')
  assert.deepEqual(bound.handoff, handoff)
  assert.deepEqual(bound.evidence, evidence)
  const move = () => act('reassign', { id: bound.id, worker: 'other' })
  await assert.rejects(move(), /bound to its recipient/)
  bound.status = 'working'
  const w = project.workers[0]
  w.run = { task: bound.id, turn: 'turn' }
  c.stop = () => assert.fail('Interrupted a bound assignment')
  await assert.rejects(move(), /bound to its recipient/)
  assert.equal(w.run.stop, undefined)
  assert.equal(bound.worker, 'recipient')
})

test('changing only the original result identity invalidates edit and Inbox approvals', (t) => {
  const { project, bound } = fixture(t)
  for (const task of project.tasks) {
    task.status = 'blocked'
    project.issues.push({
      id: id(),
      kind: 'question',
      title: 'Continue?',
      worker: task.worker,
      task: task.id,
    })
  }
  const scope = () => answerScope(decisionGroups([project])[0])
  const version = assignmentVersion(bound)
  const before = scope()
  assert.ok(before)
  bound.handoff.source.attempt = 'different-attempt'
  assert.notEqual(version, assignmentVersion(bound))
  assert.notEqual(before, scope())
})
