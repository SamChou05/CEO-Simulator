import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { devNull } from 'node:os'
import { Store, id, makeProject } from '../server/store.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { validApi, validApiInput } from '../server/component-api-spec.mjs'
import { validDesign } from '../server/design-spec.mjs'
import { testComponentApi, componentApi } from '../server/component-api.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const counter = {
  id: 'tally',
  description: 'Add to a running total',
  inputs: [{ name: 'amount', type: 'number' }],
  resources: ['store'],
  files: [],
  source:
    'function handle({input,store}){const total=(store.total??0)+input.amount;return {data:{total},store:{total}}}',
  tests: [
    { input: '{"amount":3}', expect: '{"total":3}' },
    { input: '{"amount":5}', expect: '{"total":8}' },
  ],
}
const inspect = {
  id: 'inspect',
  description: 'Compare source inventory to history',
  inputs: [],
  resources: ['gitHistory', 'fileIndex'],
  files: ['README.md'],
  source:
    'function handle({files,paths,history,truncated}){return {data:{files,paths,subjects:history.map(x=>x.subject),truncated}}}',
  tests: [
    {
      input: '{}',
      expect: JSON.stringify({
        files: { 'README.md': 'Example\n' },
        paths: ['README.md', 'src/app.ts', 'src/util.ts', 'test/app.test.ts'],
        subjects: ['Fix search', 'Add search'],
        truncated: false,
      }),
    },
  ],
}
function fixture(t) {
  const cwd = temporaryRepository(t)
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Fixture', cwd, 'main')
  db.save(p)
  const ws = new Coordinator(db, new EventEmitter())
  const body = (api, input = {}) => ({
    project: p.id,
    component: 'widget',
    api,
    key: id(),
    operation: { kind: 'api', id: api.id, input },
  })
  const call = (body, signal) => componentApi(ws, body, signal)
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'core.hooksPath=' + devNull,
        ...args,
      ],
      { cwd, env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' } },
    )
  const write = (file, text) => writeFileSync(join(cwd, file), text)
  return { body, call, git, cwd, write, ws }
}
test('designs bind typed handlers, exact permissions and constrained resource sets', () => {
  const design = (apis, permissions = ['api']) => ({
    name: 'Tool',
    summary: 'Tool',
    rules: [],
    panels: [],
    components: [
      { id: 'tool', name: 'Tool', location: 'workspace', source: 'function render() {}', permissions, apis },
    ],
  })
  assert.ok(validDesign(design([counter, inspect])))
  assert.ok(validDesign(design([], [])))
  for (const d of [
    design([counter, counter]),
    design([inspect], []),
    design([]),
    design([{ ...counter, resources: ['store', 'gitHistory'] }]),
    design([{ ...counter, files: ['note.txt'] }]),
  ])
    assert.equal(validDesign(d), false)
  for (const fields of [
    { files: ['.env'] },
    { files: ['/etc/passwd'] },
    { files: ['../file'] },
    { files: ['.git/config'] },
    { resources: ['shell'] },
    { resources: ['fileIndex', 'fileIndex'] },
    { tests: [] },
    { tests: [{ input: 'null', expect: '{}' }] },
    { tests: [{ input: '{}', expect: '5' }] },
    { inputs: [{ name: '__proto__', type: 'string' }] },
    { admin: true },
    { source: 'x'.repeat(12001) },
  ]) {
    assert.equal(validApi({ ...inspect, ...fields }), false)
  }
  assert.ok(validApiInput(counter, { amount: 7 }))
  for (const args of [null, {}, { amount: '1' }, { amount: 1, path: 'hidden' }, { amount: Infinity }])
    assert.equal(validApiInput(counter, args), false)
})

test('only declared data reaches the handler and simulations cannot read local data', async (t) => {
  const { body, call, git, cwd, write } = fixture(t)
  assert.deepEqual(await call(body({ ...inspect, resources: ['gitHistory'], files: [] })), {
    files: {},
    paths: [],
    subjects: [],
    truncated: false,
  })
  write('README.md', 'My notes')
  write('.env', 'MY_KEY=abc')
  write('.gitignore', 'ignored.txt\n')
  write('ignored.txt', 'Secret')
  write('src.js', '// real')
  symlinkSync('README.md', join(cwd, 'link'))
  git('add', 'README.md', 'src.js')
  git('commit', '-qm', 'Add real code')
  git('commit', '--allow-empty', '-qm', 'password="private-value"')
  const preview = await testComponentApi({ api: inspect })
  assert.deepEqual(preview.data, JSON.parse(inspect.tests[0].expect))
  await assert.rejects(testComponentApi({ api: inspect, project: 'spoof' }), /Invalid/)
  const data = await call(body(inspect))
  assert.deepEqual(data.files, { 'README.md': 'My notes' })
  assert.deepEqual(data.subjects, ['Add real code'])
  assert.deepEqual(data.paths, ['.gitignore', 'README.md', 'src.js'])
  assert.equal(data.truncated, true)
  assert.deepEqual(await call(body({ ...inspect, resources: [], files: [] })), {
    files: {},
    paths: [],
    subjects: [],
    truncated: false,
  })
  for (const name of ['link', 'ignored.txt'])
    await assert.rejects(call(body({ ...inspect, files: [name] })), /approved project data/)
  write('README.md', 'password="private-value"')
  await assert.rejects(call(body(inspect)), /approved project data/)
})

test('generated store writes survive retries and invalid input, previews and cancellations never commit', async (t) => {
  const { body, call } = fixture(t)
  await testComponentApi({ api: counter })
  const req = body(counter, { amount: 3 })
  await assert.rejects(call({ ...req, operation: { ...req.operation, id: 'unregistered' } }), /Invalid/)
  await assert.rejects(call({ ...req, operation: { ...req.operation, input: { amount: '3' } } }), /Invalid/)
  await assert.rejects(call({ ...req, cwd: 'override' }), /Invalid/)
  await assert.rejects(call(req, AbortSignal.abort()))
  const [a, b] = await Promise.all([call(req), call(req)])
  assert.deepEqual(a, { total: 3 })
  assert.deepEqual(a, b)
  await assert.rejects(
    call({ ...req, api: { ...counter, source: counter.source + ' ' } }),
    /different API call/,
  )
  assert.deepEqual(await call(body(counter, { amount: 4 })), { total: 7 })
  assert.deepEqual(await call({ ...body(counter, { amount: 1 }), component: 'other' }), { total: 1 })
})

test('server rejects faulty fixtures and extra capabilities in handler responses', async () => {
  await assert.rejects(testComponentApi({ api: { ...counter, tests: [counter.tests[1]] } }), /test 1/)
  for (const source of [
    'function handle(){return {data:{},store:{}}}',
    'function handle(){return {data:{},operation:{kind:"launchAgent"}}}',
    'function handle(){return {data:{value:"x".repeat(8193)}}}',
    'function handle(){return {data:{token:"private123"}}}',
  ]) {
    await assert.rejects(
      testComponentApi({ api: { ...inspect, source }, input: {}, store: {} }),
      /handle must return|non-private/,
    )
  }
})
