import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const source = await readFile(new URL('../src/preview/taskReceipt.ts', import.meta.url), 'utf8')
const {
  checkDefinition,
  captureTaskReceipt,
  currentTaskReceipt,
  taskReceiptState,
  parseTaskReceipt,
  earlierTasks,
} = await import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)))

const check = {
  id: 'cart',
  worker: 'preferred',
  taskId: 'fix',
  annotation: {
    id: 7,
    label: 'Cart total',
    url: 'http://localhost:5173/cart?test=private',
    viewport: { name: 'Mobile', width: 390, height: 844 },
    rect: { x: 10, y: 20, width: 160, height: 50 },
    note: 'Add two apples',
  },
  actual: 'Two dollars',
  expected: 'Four dollars',
  before: { id: 'local-picture', addedAt: 20 },
  result: { at: 30, status: 'fail', actual: 'Prior manual observation' },
}
const after = { branch: 'main', revision: 'a'.repeat(40), dirty: false }
const attempt = {
  id: 'run',
  worker: 'owner',
  turn: 'turn',
  status: 'completed',
  cwd: '/fixtures/blue',
  startedAt: 40,
  endedAt: 50,
  after,
}
const task = {
  id: 'fix',
  title: 'Recompute quantities',
  worker: 'owner',
  assignmentVersion: 'v1',
  status: 'completed',
  attempts: [attempt],
}
const project = {
  id: 'harbor',
  name: 'Harbor',
  cwd: '/fixtures/main',
  workers: [
    { id: 'preferred', name: 'Bo' },
    { id: 'owner', name: 'Bo', cwd: attempt.cwd },
  ],
  tasks: [task],
}
const receipt = captureTaskReceipt(project, check)

test('manual retest captures the exact completed task, independent of the preferred agent and prior result', () => {
  assert.deepEqual(receipt, {
    project: 'harbor',
    check: 'cart',
    definition: checkDefinition(check),
    task: 'fix',
    assignmentVersion: 'v1',
    worker: 'owner',
    attempt: 'run',
    turn: 'turn',
    cwd: attempt.cwd,
    ...after,
  })
  assert.doesNotMatch(JSON.stringify(receipt), /private|local-picture|apples|dollars|observation|Recompute/)
  const stored = JSON.parse(JSON.stringify(receipt))
  const next = { ...check, result: { status: 'pass', at: 60, actual: 'Looks right', receipt: stored } }
  assert.equal(taskReceiptState(project, next, stored), 'current')
  assert.equal(taskReceiptState(project, check), 'historical')
  assert.equal(taskReceiptState(project, { ...check, taskId: undefined }, stored), 'historical')
  assert.equal(taskReceiptState(project, { ...check, taskId: undefined }), 'unlinked')
  assert.equal(currentTaskReceipt(project, check), false)
})

test('a timestamp can rule out a manual pass but cannot identify the fix', () => {
  function state(at, latest = attempt, run = receipt) {
    const current = { ...project, tasks: [{ ...task, attempts: [latest] }] }
    return taskReceiptState(
      current,
      { ...check, result: { ...check.result, status: 'pass', at, receipt: run } },
      run,
    )
  }
  assert.equal(state(39, { ...attempt, endedAt: undefined }), 'historical')
  assert.equal(state(49), 'historical')
  assert.equal(state(50), 'current')
  assert.equal(state(60, { ...attempt, recoveredAt: 65 }), 'historical')
  assert.equal(state(65, { ...attempt, recoveredAt: 65 }), 'current')
  assert.equal(state(999, { ...attempt, id: 'next', turn: 'other' }), 'historical')
  assert.equal(state(999, attempt, null), 'historical')
  // An old observation must not prevent a fresh retest.
  assert.ok(currentTaskReceipt(project, check, receipt))
  const conflicting = { ...project, issues: [{ id: 'open', kind: 'review', task: task.id }] }
  assert.equal(captureTaskReceipt(conflicting, check), undefined)
  assert.equal(currentTaskReceipt(conflicting, check, receipt), false)
})

test('an older checklist can recover an earlier task only from its own matching receipt', () => {
  const next = { ...check, taskId: 'next', result: { ...check.result, receipt } }
  assert.deepEqual(earlierTasks(project, next), ['fix'])
  assert.deepEqual(earlierTasks(project, { ...next, earlierTaskIds: ['other', 'fix'] }), ['other', 'fix'])
  assert.deepEqual(earlierTasks({ ...project, id: 'foreign' }, next), [])
  assert.deepEqual(earlierTasks(project, { ...next, id: 'other' }), [])
  assert.deepEqual(earlierTasks(project, { ...next, expected: 'Six' }), [])
})

test('definition binds the target, area, instructions and original behavior, excluding labels and attachments', () => {
  const { annotation: a } = check
  const renamed = {
    ...check,
    worker: 'owner',
    steps: a.note,
    before: undefined,
    result: undefined,
    annotation: {
      ...a,
      id: 2,
      label: 'Renamed',
      viewport: { width: 390, height: 844, name: 'Phone' },
      rect: { y: 20, height: 50, width: 160, x: 10 },
    },
  }
  assert.equal(currentTaskReceipt(project, renamed, receipt), true)
  for (const change of [
    { steps: 'Add just one' },
    { actual: 'Unknown' },
    { expected: 'Six' },
    { annotation: { ...a, note: 'Change quantity' } },
    { annotation: { ...a, url: a.url + '#other' } },
    { annotation: { ...a, viewport: { ...a.viewport, width: 391 } } },
    { annotation: { ...a, rect: { ...a.rect, y: 21 } } },
  ]) {
    const changed = { ...check, ...change }
    assert.notEqual(checkDefinition(check), checkDefinition(changed))
    assert.equal(taskReceiptState(project, changed, receipt), 'historical')
  }
})

test('rechecking after an image write rejects changed identities, reassignments, edits and completed retries', () => {
  const held = structuredClone(receipt)
  const original = structuredClone(project)
  for (const patch of [
    { ...project, id: 'other' },
    { ...project, tasks: [{ ...task, assignmentVersion: 'v2' }] },
    ...[
      { id: 'retry' },
      { turn: 'replacement' },
      { after: { ...after, dirty: true } },
      { after: { ...after, branch: 'other' } },
      { after: { ...after, revision: 'b'.repeat(40) } },
    ].map((change) => ({ ...project, tasks: [{ ...task, attempts: [{ ...attempt, ...change }] }] })),
    {
      ...project,
      tasks: [
        { ...task, worker: 'preferred', attempts: [{ ...attempt, worker: 'preferred', cwd: project.cwd }] },
      ],
    },
    { ...project, tasks: [{ ...task, attempts: [attempt, { ...attempt, id: 'retry', turn: 'new' }] }] },
  ]) {
    assert.ok(captureTaskReceipt(patch, check))
    assert.equal(currentTaskReceipt(patch, check, held), false)
    assert.equal(taskReceiptState(patch, check, held), 'historical')
  }
  for (const changed of [
    { ...check, id: 'copy' },
    { ...check, taskId: 'other' },
  ])
    assert.equal(currentTaskReceipt(project, changed, held), false)
  assert.deepEqual(held, receipt)
  assert.deepEqual(project, original)
})

test('ambiguous, missing, planning or unfinished work never falls back to an older run or a matching name', () => {
  const owner = project.workers[1]
  for (const p of [
    { ...project, demo: true },
    { ...project, tasks: [task, task] },
    { ...project, tasks: [{ ...task, id: 'other' }] },
    { ...project, workers: [owner, owner] },
    { ...project, workers: [project.workers[0]] },
    { ...project, workers: [{ ...owner, run: { task: 'fix' } }] },
    { ...project, workers: [{ ...owner, cwd: '/moved' }] },
    ...[
      { assignmentVersion: undefined },
      { status: 'working' },
      { planOnly: true },
      { proposal: {} },
      { attempts: [] },
      { attempts: {} },
      { attempts: [attempt, attempt] },
      { attempts: [{ ...attempt, turn: '' }] },
      { attempts: [{ ...attempt, worker: 'preferred' }] },
      { attempts: [attempt, { ...attempt, id: 'next', status: 'interrupted' }] },
    ].map((change) => ({ ...project, tasks: [{ ...task, ...change }] })),
  ]) {
    assert.equal(captureTaskReceipt(p, check), undefined)
    assert.equal(taskReceiptState(p, check, receipt), 'historical')
  }
})

test('checkout data is optional, copied from the attempt only and bounded on load', () => {
  const p = structuredClone(project)
  const last = p.tasks[0].attempts[0]
  delete last.cwd
  last.after.error = 'Unavailable'
  const sparse = captureTaskReceipt(p, check)
  assert.ok(sparse)
  for (const k of ['cwd', 'revision', 'branch', 'dirty']) assert.equal(Object.hasOwn(sparse, k), false)
  const reordered = Object.fromEntries(Object.entries(receipt).reverse())
  assert.equal(currentTaskReceipt(project, check, reordered), true)
  assert.deepEqual(parseTaskReceipt({ ...reordered, image: 'private', status: 'pass' }), receipt)
  for (const invalid of [
    null,
    [],
    0,
    {},
    ...[
      { task: ' ' },
      { turn: null },
      { attempt: 3 },
      { dirty: 'false' },
      { definition: 'wrong' },
      { cwd: 'x'.repeat(4097) },
      { branch: 'main\nchanged' },
      { revision: [] },
    ].map((change) => ({ ...receipt, ...change })),
  ]) {
    assert.equal(parseTaskReceipt(invalid), undefined)
    assert.equal(currentTaskReceipt(project, check, invalid), false)
  }
})
