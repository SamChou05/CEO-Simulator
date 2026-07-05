import assert from 'node:assert/strict'
import test from 'node:test'
import { scopePreview } from '../src/missions/scopePreview.mjs'

const step = (id, worker, files, deps = []) => ({ id, worker, files, deps })
const project = () => ({
  cwd: '/repo',
  workers: [{ id: 'a' }, { id: 'b' }, { id: 'c', cwd: '/worktree' }, { id: 'fork', cwd: '/worktree' }],
  tasks: [],
})

test('one example per overlapping owner pair respects path boundaries and checkout directories', () => {
  const p = project()
  const steps = [
    step('one', 'a', './src/lib/,\n docs , src/lib'),
    step('two', 'b', 'src/library/test, src/lib/main.js, docs/readme'),
    step('three', 'a', 'src/liberty, src/lib/deep'),
    step('four', 'c', 'src/lib'),
    step('five', 'fork', 'src/lib'),
  ]
  const before = structuredClone({ p, steps })
  assert.deepEqual(scopePreview(p, steps), {
    conflicts: [
      { stage: 1, otherStage: 2, path: 'docs', otherPath: 'docs/readme' },
      { stage: 4, otherStage: 5, path: 'src/lib', otherPath: 'src/lib' },
    ],
    unknown: [],
  })
  assert.deepEqual({ p, steps }, before)
})

test('transitive prerequisites in either order suppress conflicts but independent branches remain', () => {
  const result = scopePreview(project(), [
    step('final', 'a', 'src', ['merge']),
    step('first', 'b', 'src', ['root']),
    step('second', 'a', 'src', ['root']),
    step('merge', 'a', 'src', ['first', 'second']),
    step('root', 'b', 'src'),
    step('after', 'a', 'src', ['second']),
  ])
  assert.deepEqual(
    result.conflicts.map((c) => [c.stage, c.otherStage]),
    [
      [2, 3],
      [2, 6],
    ],
  )
})

test('only work in progress, blocked work and the specific reserved code check are shown', () => {
  const p = project()
  p.workers.push({ id: 'd', run: { checking: true, task: 'verify' } }, { id: 'e' })
  p.tasks = [
    'working',
    'blocked',
    'verify',
    'waiting',
    'completed',
    'failed',
    'queued',
    'cancelled',
    'interrupted',
  ].map((id) => ({
    id,
    files: 'src',
    worker: id === 'working' ? 'b' : id === 'blocked' ? 'e' : 'd',
    status: id === 'verify' ? 'waiting' : id,
  }))
  p.tasks.push(
    { id: 'same', worker: 'a', status: 'working', files: 'src' },
    { id: 'separate', worker: 'fork', status: 'blocked', files: 'src' },
  )
  const { conflicts } = scopePreview(p, [step('s', 'a', './src/config.json')])
  assert.deepEqual(
    conflicts,
    p.tasks.slice(0, 3).map((task, i) => ({
      stage: 1,
      path: 'src/config.json',
      otherPath: 'src',
      task,
      ...(i === 2 && { checking: true }),
    })),
  )
})

test('missing owners, unspecified paths and unknown checkout locations do not imply safety or conflict', () => {
  const p = project()
  delete p.cwd
  p.workers.push({ id: 'past', archived: true, cwd: '/worktree' })
  const steps = [
    step('one', 'a', 'src'),
    step('two', 'b', 'src'),
    step('three', 'c', ' ,\n ./'),
    step('four', 'missing', 'src'),
    step('five', 'past', 'src'),
    step('six', 'fork', 'src'),
  ]
  assert.deepEqual(scopePreview(p, steps), { conflicts: [], unknown: [1, 2, 3, 4, 5] })
  p.demo = true
  assert.deepEqual(scopePreview(p, steps), {
    conflicts: [{ stage: 1, otherStage: 2, path: 'src', otherPath: 'src' }],
    unknown: [3, 4, 5],
  })
})

test('large disjoint path lists still detect a single nested path near the end', () => {
  const files = Array.from({ length: 5000 }, (_, i) => 'src/' + i)
  const { conflicts } = scopePreview(project(), [
    step('a', 'a', files.join(',') + ',z/file'),
    step('b', 'b', files.map((s) => s + '-v2').join('\n') + ',z'),
  ])
  assert.deepEqual(conflicts, [{ stage: 1, otherStage: 2, path: 'z/file', otherPath: 'z' }])
})
