import assert from 'node:assert/strict'
import test from 'node:test'
import { maxWorkflowBytes, parseWorkflow, serializeWorkflow } from '../src/missions/workflowJson.mjs'

const stage = (id, deps = []) => ({ id, title: 'Task ' + id, deps })
const document = (...steps) => ({ version: 1, goal: 'Ship settings', steps })
const read = (doc, options) => parseWorkflow(JSON.stringify(doc), options)
const single = document(stage('build'))

test('export replaces runtime IDs, preserves instructions and remaps forward references', () => {
  const worker = { id: 'worker-secret', name: 'Kim', cwd: '/private', chat: ['private history'] }
  const fields = {
    title: '  Check the settings page  ',
    context: 'Read "docs: settings"\n<script>test()</script>\n{"review":false}',
    files: 'src/ui, tests/設定',
    expected: 'Tests pass ✓',
    review: true,
  }
  const plan = {
    goal: ' Ship settings ',
    missionId: 'mission-secret',
    project: 'project-secret',
    steps: [
      {
        ...fields,
        id: 'check-secret',
        worker: worker.id,
        deps: ['build-secret'],
        codeDeps: ['build-secret'],
        task: 'task-secret',
      },
      {
        ...fields,
        id: 'build-secret',
        worker: 'missing-secret',
        deps: [],
        codeDeps: [],
        result: 'private result',
      },
    ],
  }
  const before = structuredClone(plan)
  const text = serializeWorkflow(plan, [worker])
  assert.deepEqual(plan, before)
  assert.deepEqual(JSON.parse(text), {
    version: 1,
    goal: plan.goal,
    steps: [
      { ...fields, id: 'stage-1', owner: 'Kim', deps: ['stage-2'], codeDeps: ['stage-2'] },
      { ...fields, id: 'stage-2', owner: '', deps: [], codeDeps: [] },
    ],
  })
  const { workflow, owners } = parseWorkflow(text)
  assert.deepEqual(owners, ['Kim', ''])
  assert.deepEqual(workflow, {
    goal: plan.goal,
    steps: [
      { ...fields, id: 'stage-1', worker: '', deps: ['stage-2'], codeDeps: ['stage-2'] },
      { ...fields, id: 'stage-2', worker: '', deps: [], codeDeps: [] },
    ],
  })
})

test('owner labels stay unassigned even when duplicated or identical to a worker ID', () => {
  const doc = document(
    { ...stage('s1'), owner: 'user-123' },
    { ...stage('s2'), owner: 'user-123', review: false },
    stage('s3'),
  )
  const { workflow, owners } = read(doc, { defaultReview: true })
  assert.deepEqual(owners, ['user-123', 'user-123', ''])
  assert.deepEqual(
    workflow.steps.map((s) => s.worker),
    ['', '', ''],
  )
  assert.deepEqual(
    workflow.steps.map((s) => s.review),
    [true, false, true],
  )
  assert.deepEqual(workflow.steps[2], {
    ...stage('s3'),
    review: true,
    files: '',
    context: '',
    expected: '',
    worker: '',
    codeDeps: [],
  })
})

test('invalid syntax, unsupported versions, unknown keys and duplicate keys fail closed', () => {
  for (const text of ['', '{', 'null', '[]', 'false']) assert.throws(() => parseWorkflow(text))
  for (const version of [undefined, '1', 2]) assert.throws(() => read({ ...single, version }), /version/i)
  for (const extra of [{ missionId: 'existing' }, { worker: 'worker-id' }, { ['__proto__']: {} }]) {
    assert.throws(() => read({ ...single, ...extra }))
    assert.throws(() => read(document({ ...stage('build'), ...extra })))
  }
  const text = JSON.stringify(single)
  assert.throws(() => parseWorkflow(text.replace('"version":1', '"version":2,"version":1')))
  assert.throws(() => parseWorkflow(text.replace('"deps":[]', '"deps":["missing"],"d\\u0065ps":[]')))
})

test('errors identify the field or stage to correct and a valid retry succeeds', () => {
  for (const goal of [' ', 2, 'a'.repeat(4001)]) assert.throws(() => read({ ...single, goal }), /goal/i)
  for (const invalid of [
    { id: 'bad:id' },
    { id: 'x'.repeat(81) },
    { id: undefined },
    { title: '\n' },
    { title: 9 },
    { owner: false },
    { review: 'true' },
    { expected: [] },
    { files: {} },
    { context: null },
    { deps: undefined },
    { deps: 'build' },
    { deps: [123] },
    { codeDeps: null },
  ]) {
    const broken = document(stage('build'), { ...stage('test'), ...invalid })
    assert.throws(() => read(broken), /stage 2|step 2|steps\[1\]/i, JSON.stringify(invalid))
  }
  assert.equal(read(single).workflow.goal, single.goal)
})

test('references must be unique, complete and acyclic even outside the first component', () => {
  const build = stage('build')
  for (const next of [
    build,
    stage('test', ['missing']),
    stage('test', ['build', 'build']),
    stage('test', ['test']),
  ])
    assert.throws(() => read(document(build, next)))
  const cycle = document(build, stage('A', ['C']), stage('B', ['A']), stage('C', ['B']))
  assert.throws(() => read(cycle), /cycle|circular|loop/i)
})

test('code links require unique prerequisites and a live project', () => {
  const stages = (codeDeps) => document(stage('a'), stage('b'), { ...stage('c', ['a']), codeDeps })
  for (const refs of [['b'], ['a', 'a'], ['missing']]) assert.throws(() => read(stages(refs)))
  assert.throws(() => read(stages(['a']), { demo: true }), /code|demo/i)
  assert.deepEqual(read(stages(['a'])).workflow.steps[2].codeDeps, ['a'])
})

test('stage and UTF-8 limits accept exact boundaries', () => {
  const stages = Array.from({ length: 50 }, (_, i) => stage(String(i)))
  stages[0].deps = stages.slice(1).map((s) => s.id)
  assert.equal(read(document(...stages)).workflow.steps.length, 50)
  assert.throws(() => read(document()))
  assert.throws(() => read(document(...stages, stage('extra'))))
  const raw = JSON.stringify({ ...single, goal: '設定' })
  const full = raw + ' '.repeat(maxWorkflowBytes - Buffer.byteLength(raw))
  assert.equal(parseWorkflow(full).workflow.goal, '設定')
  assert.throws(() => parseWorkflow(full + ' '))
})
