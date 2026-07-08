import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { assignmentVersion, checkAssignmentVersion } from '../server/assignment-version.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

const assignment = () => ({
  id: 'layout',
  worker: 'A',
  title: 'Verify the layout',
  expected: 'All panels fit',
  files: 'src/layout',
  context: 'Include small screens',
  deps: ['ui', 'docs'],
  codeDeps: ['ui'],
  decisionRefs: [{ id: 'breakpoints', revision: 2 }],
  github: { repo: 'example/project', kind: 'issue', number: 42 },
  review: true,
  requireCheck: true,
  checkGeneration: 'approval-1',
  parent: 'release',
})

test('a version survives serialization, reordered object keys and runtime updates', () => {
  const task = assignment()
  const saved = structuredClone(task)
  const version = assignmentVersion(task)
  assert.match(version, /^[0-9a-f]{32}$/)
  assert.equal(assignmentVersion(task), version)
  assert.deepEqual(task, saved)
  const reordered = Object.fromEntries(Object.entries(saved).reverse())
  reordered.github = { number: 42, repo: 'example/project', kind: 'issue' }
  reordered.decisionRefs = [{ revision: 2, id: 'breakpoints' }]
  assert.equal(assignmentVersion(JSON.parse(JSON.stringify(reordered))), version)
  const running = {
    ...task,
    status: 'working',
    at: 123,
    waitReason: 'Waiting for code',
    checkReason: 'Check pending',
    checkRuns: [{ id: 'run', status: 'passed' }],
    attempts: [{ id: 'attempt', checkRunId: 'run' }],
    continuation: 'Resume work',
    result: 'Done',
    conversation: ['Update'],
    activity: ['Started'],
    assignmentVersion: 'old-snapshot',
  }
  assert.equal(assignmentVersion(running), version)
  checkAssignmentVersion(running, { expectedAssignmentVersion: version })
})

test('each editable field changes the version even when mutated in place', () => {
  const edits = {
    id: (t) => (t.id = 'other'),
    worker: (t) => (t.worker = 'B'),
    title: (t) => (t.title += ' again'),
    expected: (t) => (t.expected += ' on mobile'),
    files: (t) => (t.files += ',docs'),
    context: (t) => (t.context += ' and print'),
    deps: (t) => (t.deps[1] = 'styles'),
    codeDeps: (t) => t.codeDeps.push('docs'),
    decision: (t) => (t.decisionRefs[0].id = 'colors'),
    revision: (t) => t.decisionRefs[0].revision++,
    repo: (t) => (t.github.repo = 'example/other'),
    kind: (t) => (t.github.kind = 'pr'),
    number: (t) => t.github.number++,
    review: (t) => (t.review = false),
    requireCheck: (t) => (t.requireCheck = false),
    checkGeneration: (t) => (t.checkGeneration = 'approval-2'),
    parent: (t) => (t.parent = 'other-release'),
  }
  for (const [field, edit] of Object.entries(edits)) {
    const task = assignment()
    const before = assignmentVersion(task)
    edit(task)
    const after = assignmentVersion(task)
    assert.notEqual(after, before, field)
    assert.equal(assignmentVersion(structuredClone(task)), after, field)
  }
})

test('a legacy task without github is distinct from an explicitly removed link', () => {
  const task = assignment()
  const linked = assignmentVersion(task)
  delete task.github
  const legacy = assignmentVersion(task)
  task.github = null
  assert.equal(new Set([linked, legacy, assignmentVersion(task)]).size, 3)
})

test('omitted legacy defaults match empty values while disabled check generations remain significant', () => {
  const legacy = { id: 'layout', worker: 'A', title: 'Verify the layout' }
  const task = {
    ...legacy,
    expected: '',
    files: '',
    context: '',
    deps: [],
    codeDeps: [],
    decisionRefs: [],
    review: false,
    requireCheck: false,
  }
  assert.equal(assignmentVersion(legacy), assignmentVersion(task))
  task.checkGeneration = 'disabled-1'
  const previous = assignmentVersion(task)
  task.checkGeneration = 'disabled-2'
  assert.notEqual(assignmentVersion(task), previous)
})

test('reordering prerequisites in place changes their version', () => {
  const task = assignment()
  task.codeDeps = [...task.deps]
  task.decisionRefs.push({ id: 'palette', revision: 1 })
  const original = assignmentVersion(task)
  for (const key of ['deps', 'codeDeps', 'decisionRefs']) {
    task[key].reverse()
    assert.notEqual(assignmentVersion(task), original, key)
    task[key].reverse()
    assert.equal(assignmentVersion(task), original, key)
  }
})

test('versioning covers the full context and preserves field boundaries', () => {
  const task = assignment()
  task.context = 'x'.repeat(256 * 1024) + '😀'
  const before = assignmentVersion(task)
  task.context += '.'
  assert.notEqual(assignmentVersion(task), before)
  assert.notEqual(
    assignmentVersion({ ...task, title: 'a\0b', expected: 'c' }),
    assignmentVersion({ ...task, title: 'a', expected: 'b\0c' }),
  )
  assert.notEqual(
    assignmentVersion({ ...task, context: '\ud800' }),
    assignmentVersion({ ...task, context: '\ufffd' }),
  )
})

test('a non-string text value cannot hide subsequent in-place edits', () => {
  const task = assignment()
  task.context = ['first']
  const original = assignmentVersion(task)
  task.context.push('second')
  assert.notEqual(assignmentVersion(task), original)
})

test('only an omitted, undefined or current expected version permits an edit', () => {
  const task = assignment()
  const stale = assignmentVersion(task)
  task.decisionRefs[0].revision++
  const current = assignmentVersion(task)
  const saved = structuredClone(task)
  checkAssignmentVersion(task, {})
  checkAssignmentVersion(task, { expectedAssignmentVersion: undefined })
  checkAssignmentVersion(task, { expectedAssignmentVersion: current })
  for (const expectedAssignmentVersion of [stale, null, '', false, [current]]) {
    assert.throws(
      () => checkAssignmentVersion(task, { expectedAssignmentVersion }),
      /changed|conflict|updated|reopen|refresh|stale|newer/i,
    )
  }
  assert.deepEqual(task, saved)
})

test('snapshot versions protect edits and stops across a restart without breaking request retries', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Assignments', null, 'main')
  project.demo = true
  project.paused = true
  project.workers = ['A', 'B'].map((name) => ({ id: name, name, role: 'Developer', chat: [] }))
  db.save(project)
  let c = new Coordinator(db, new EventEmitter())
  const act = (type, data) => c.action({ type, key: id(), project: project.id, ...data })
  const read = () => c.snapshot().projects[0].tasks[0]
  const key = await act('task', { worker: 'A', title: 'Original goal' })
  const stale = { id: key, expectedAssignmentVersion: read().assignmentVersion }
  assert.equal(stale.expectedAssignmentVersion, assignmentVersion(c.projects[0].tasks[0]))
  const edit = { ...stale, key: id(), worker: 'A', title: 'Revised goal' }
  await act('editTask', edit)
  const current = read().assignmentVersion
  assert.notEqual(current, stale.expectedAssignmentVersion)
  const saved = db.load()
  assert.equal(Object.hasOwn(saved[0].tasks[0], 'assignmentVersion'), false)
  await assert.rejects(act('editTask', { ...stale, worker: 'A', title: 'Stale goal' }), /assignment changed/i)
  await assert.rejects(act('reassign', { ...stale, worker: 'B' }), /assignment changed/i)
  await assert.rejects(act('cancel', stale), /assignment changed/i)
  assert.deepEqual(db.load(), saved)

  c = new Coordinator(db, new EventEmitter())
  assert.equal(read().assignmentVersion, current)
  assert.equal(await act('editTask', edit), key)
  await act('pause', { paused: false })
  assert.equal(read().status, 'working')
  assert.equal(read().assignmentVersion, current)
  await assert.rejects(act('interrupt', { ...stale, worker: 'A' }), /assignment changed/i)
  assert.equal(read().status, 'working')
  await act('interrupt', { id: key, worker: 'A', expectedAssignmentVersion: current })
  assert.equal(read().status, 'interrupted')
})
