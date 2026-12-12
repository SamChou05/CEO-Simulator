import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// Bundle the real browser selector and its missionScope dependency in memory.
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/missions/runSelection.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { runSelection, sameRuns } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

const ref = (project, mission) => ({ project, mission })
const run = (id, ...tasks) => ({
  id,
  goal: 'Release',
  at: 1,
  steps: tasks.map((task, i) => ({ id: 's' + i, task })),
})

// Every project deliberately reuses the same mission, task, worker and message IDs.
function project(id) {
  return {
    id,
    missions: [run('ship', 'stage'), run('all', 'library')],
    tasks: [
      { id: 'nested', parent: 'child', worker: 'peer' },
      { id: 'child', parent: 'stage', worker: 'lead' },
      { id: 'stage', worker: 'lead', deps: ['library'] },
      { id: 'library', worker: 'lead' },
      { id: 'elsewhere', worker: 'peer', title: 'Release' },
    ],
    messages: [
      { id: 'reply', from: 'lead', to: 'peer', replyTo: 'question', task: 'library' },
      { id: 'question', from: 'peer', to: 'lead', task: 'nested' },
      { id: 'stage', from: 'lead', to: 'peer', usageRoot: 'task:library' },
      { id: 'unrelated', from: 'lead', to: 'peer', text: 'Release' },
    ],
  }
}

test('saved choices compare as sets of exact project and mission pairs', () => {
  const a = ref('p', 'ship')
  const b = ref('q', 'all')
  const selected = Object.freeze([a, b, { ...a }])
  assert.ok(sameRuns(undefined, []))
  assert.ok(sameRuns(selected, [b, a]))
  assert.ok(sameRuns([b, a], selected))
  assert.ok(!sameRuns(selected, [a]))
  assert.ok(!sameRuns(selected, [ref('p', 'all'), ref('q', 'ship')]))
  assert.ok(!sameRuns([ref('p:q', 'r')], [ref('p', 'q:r')]))
  assert.ok(!sameRuns([ref('p', 'ship')], [ref('p', 'Ship')]))
  assert.ok(!sameRuns([a, ref('p', 'gone')], [a]))
})

test('only a cleared or absent selection disables filtering', () => {
  const projects = [project('p')]
  assert.equal(runSelection(projects), undefined)
  assert.equal(runSelection(projects, []), undefined)
  for (const refs of [
    [ref('gone', 'ship')],
    [ref('p', 'gone')],
    [ref('p', ' ship')],
    [null],
    [{}],
    null,
    {},
  ]) {
    assert.deepEqual(runSelection(projects, refs), new Map())
    assert.equal(sameRuns(refs, []), false)
  }
  assert.deepEqual(runSelection([], [ref('p', 'ship')]), new Map())
  assert.deepEqual(runSelection(undefined, [ref('p', 'ship')]), new Map())
})

test('unions exact scopes per project without crossing into other work by shared workers', () => {
  const p = project('p')
  const q = project('q')
  const projects = [p, q, project('hidden')]
  const refs = [ref('p', 'ship'), ref('q', 'ship'), ref('q', 'all'), ref('q', 'ship')]
  const before = structuredClone({ projects, refs })
  const selected = runSelection(projects, refs)
  assert.deepEqual(new Set(selected.keys()), new Set(['p', 'q']))
  assert.deepEqual([...selected.get('p').tasks.keys()].sort(), ['child', 'nested', 'stage'])
  assert.deepEqual([...selected.get('p').messages.keys()].sort(), ['question', 'reply'])
  assert.equal(selected.get('p').messages.get('reply'), p.missions[0])
  const { tasks, messages } = selected.get('q')
  assert.equal(tasks.size, 4)
  assert.equal(messages.size, 3)
  assert.equal(tasks.get('nested'), q.missions[0])
  assert.equal(tasks.get('library'), q.missions[1])
  assert.equal(tasks.get('stage'), q.missions[0])
  assert.equal(messages.get('stage'), q.missions[1])
  assert.equal(messages.get('reply'), q.missions[0])
  assert.deepEqual(runSelection(projects.toReversed(), refs.toReversed()), selected)
  assert.deepEqual({ projects, refs }, before)
})

test('a restored view follows new mission records and nested reassignment on each snapshot', () => {
  const p = project('p')
  const refs = [ref('p', 'ship')]
  const old = runSelection([p], refs)
  const next = structuredClone(p)
  next.tasks[0].worker = 'replacement'
  next.tasks.push({ id: 'new', parent: 'nested', worker: 'new-owner' })
  next.missions.reverse()
  const current = runSelection([next], JSON.parse(JSON.stringify(refs))).get('p')
  assert.equal(current.tasks.get('nested'), next.missions[1])
  assert.equal(current.tasks.get('new'), next.missions[1])
  assert.equal(current.messages.get('question'), next.missions[1])
  assert.equal(old.get('p').tasks.has('new'), false)
  assert.equal(old.get('p').tasks.get('nested'), p.missions[0])
})

test('duplicate and missing projects or missions leave other unique selections intact', () => {
  const p = project('p')
  const q = project('q')
  q.missions.push({ id: 'ship' })
  const projects = [p, { id: 'p' }, project('p'), q, { id: 'legacy' }]
  const stale = [ref('p', 'ship'), ref('q', 'ship'), ref('q', 'missing'), ref('legacy', 'all')]
  assert.deepEqual(runSelection(projects, stale), new Map())
  const mixed = runSelection(projects, [...stale, null, ref('q', 'all')])
  assert.deepEqual([...mixed.keys()], ['q'])
  assert.deepEqual(mixed.get('q').tasks, new Map([['library', q.missions[1]]]))
  assert.deepEqual(mixed.get('q').messages, new Map([['stage', q.missions[1]]]))
})

test('corrupt overlapping assignments have no arbitrary winner and preserve independent rows', () => {
  const p = project('p')
  p.missions.push(run('overlap', 'stage', 'archived-stage'))
  const refs = [ref('p', 'overlap'), ref('p', 'ship')]
  for (const order of [refs, refs.toReversed()]) {
    const result = runSelection([p], order).get('p')
    assert.deepEqual(result.tasks, new Map([['archived-stage', p.missions[2]]]))
    assert.equal(result.messages.size, 0)
  }
})
