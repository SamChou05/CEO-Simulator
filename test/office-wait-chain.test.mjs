import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `export { connections } from './src/office/connections'
              export { waitChain } from './src/office/waitGraph'
              export { missionScope } from './src/missions/scope'`,
  },
  format: 'esm',
  bundle: true,
  write: false,
})
const { connections, waitChain, missionScope } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)
const task = (id, worker, deps = [], status = 'waiting') => ({
  id,
  worker,
  deps,
  status,
  title: 'Task ' + id,
})
const project = (...tasks) => ({
  id: 'api',
  workers: ['A', 'B', 'C', 'D', 'E'].map((id) => ({ id, name: id })),
  tasks,
  messages: [],
  issues: [],
})
const follow = (p, agent = 'A', hidden = [], scope) =>
  waitChain(
    { project: p, scope: missionScope(p, scope), hidden },
    agent,
    connections(p, hidden, missionScope(p, scope)).flatMap((pair) => pair.links),
  )
const ids = (trace) => trace.rows.map((row) => row.task.id)

test('traces real task identities across a branch and a shared blocker, never a neighboring chat or another assignment', () => {
  const p = project(
    task('a', 'A', ['b', 'c']),
    task('b', 'B', ['d']),
    task('c', 'C', ['d']),
    task('d', 'A', [], 'blocked'),
    task('other', 'B', ['e']),
    task('e', 'E'),
  )
  p.messages.push({
    id: 'q',
    from: 'C',
    to: 'E',
    task: 'c',
    text: 'Can you help?',
    state: 'sent',
    kind: 'question',
  })
  p.issues.push(
    { id: 'another', worker: 'B', task: 'other', kind: 'question', title: 'Unrelated' },
    { id: 'allow', worker: 'A', task: 'd', kind: 'permission', title: 'Approve review' },
  )
  let trace = follow(p)
  assert.deepEqual(ids(trace), ['a', 'b', 'd', 'c', 'd'])
  assert.equal(trace.count, 4)
  assert.equal(trace.cycle, false)
  assert.equal(trace.rows.at(-1).repeated, true)
  assert.deepEqual(
    trace.rows.filter((row) => row.review).map((row) => row.review.panel),
    [{ kind: 'issue', id: 'allow' }],
  )
  assert.deepEqual(ids(follow(p, 'E')), [])
  p.issues[1].closed = 'Approved'
  assert.ok(follow(p).rows.every((row) => !row.review))
  p.tasks[3].status = 'completed'
  assert.deepEqual(ids(follow(p)), ['a', 'b', 'c'])
  p.tasks[1].status = 'cancelled'
  assert.deepEqual(ids(follow(p)), ['a', 'c'])
  p.tasks[2].status = 'completed'
  assert.deepEqual(ids(follow(p)), [])
})

test('a lead can have outstanding children without waiting; finished reports, hidden links and other missions stay out', () => {
  const lead = task('lead', 'A', [], 'working')
  const child = { ...task('child', 'B', ['api']), parent: 'lead' }
  const p = project(lead, child, task('api', 'C', ['deep']), task('deep', 'D', [], 'blocked'))
  p.missions = [{ id: 'run', goal: 'Release', steps: [{ task: 'lead' }] }]
  p.issues = [{ id: 'permit', kind: 'permission', task: 'deep', worker: 'D', title: 'Allow access' }]
  const trace = follow(p)
  assert.deepEqual(ids(trace), ['lead', 'child', 'api', 'deep'])
  assert.equal(trace.rows[1].relation, 'Delegated work')
  assert.equal(trace.rows[3].review.panel.id, 'permit')
  assert.deepEqual(ids(follow(p, 'A', ['delegation'])), [])
  assert.deepEqual(ids(follow(p, 'A', ['dependency'])), ['lead', 'child'])
  const scoped = follow(p, 'A', [], 'run')
  assert.equal(scoped.rows[2].relation, 'External prerequisite')
  assert.deepEqual(ids(scoped), ['lead', 'child', 'api'])
  assert.ok(scoped.rows.every((row) => !row.review))
  lead.status = 'waiting'
  lead.deps = ['child']
  assert.deepEqual(ids(follow(p)), ids(trace))
  child.status = 'cancelled'
  assert.deepEqual(ids(follow(p)), [])
  child.status = 'completed'
  assert.deepEqual(ids(follow(p)), [])
})

test('shared-file waits follow the recorded hold, not the direction a task was assigned', () => {
  const parent = task('plan', 'A', [], 'working')
  const child = {
    ...task('build', 'B', [], 'queued'),
    parent: 'plan',
    delegatedWait: { worker: 'A', task: 'plan' },
  }
  const p = project(parent, child)
  const trace = follow(p, 'B')
  assert.deepEqual(ids(trace), ['build', 'plan'])
  assert.equal(trace.rows[1].relation, 'Shared files')
  assert.equal(trace.cycle, false)
  const lead = follow(p, 'A')
  assert.deepEqual(ids(lead), ['plan', 'build'])
  assert.equal(lead.rows[1].relation, 'Delegated work')
  assert.equal(lead.cycle, false)
  p.paused = true
  assert.deepEqual(ids(follow(p, 'B')), [])
})

test('cycles, duplicate identities, and excessive depth or width stop before the wrong task can open', () => {
  const p = project(task('a', 'A', ['b', 'b']), task('b', 'B', ['c']), task('c', 'C', ['a']))
  const cycle = follow(p)
  assert.equal(cycle.cycle, true)
  assert.deepEqual(ids(cycle), ['a', 'b', 'c'])
  p.tasks.push(task('b', 'D'))
  assert.equal(follow(p).ambiguous, true)
  assert.deepEqual(ids(follow(p)), ['a'])
  p.tasks.pop()
  p.workers.push({ id: 'B', name: 'Copy' })
  assert.equal(follow(p).ambiguous, true)
  assert.deepEqual(ids(follow(p)), ['a'])
  const deep = project(
    ...Array.from({ length: 80 }, (_, i) => task(String(i), i % 2 ? 'B' : i ? 'C' : 'A', [String(i + 1)])),
  )
  assert.equal(follow(deep).limited, true)
  assert.equal(follow(deep).rows.length, 8)
  const children = Array.from({ length: 120 }, (_, i) => task(String(i), 'B'))
  const wide = project(
    task(
      'root',
      'A',
      children.map((t) => t.id),
    ),
    ...children,
  )
  assert.equal(follow(wide).limited, true)
  assert.equal(follow(wide).rows.length, 32)
})

test('an explicit same-agent prerequisite continues a visible wait without widening mission or layer scope', () => {
  const lead = task('plan', 'A')
  const child = { ...task('write', 'B', ['design']), parent: 'plan' }
  const p = project(lead, child, task('design', 'B', ['api']), task('api', 'C'))
  p.missions = [{ id: 'run', goal: 'Ship', steps: [{ task: 'plan' }] }]
  assert.deepEqual(ids(follow(p)), ['plan', 'write', 'design', 'api'])
  assert.deepEqual(ids(follow(p, 'A', ['dependency'])), ['plan', 'write'])
  assert.deepEqual(ids(follow(p, 'A', [], 'run')), ['plan', 'write', 'design'])
  child.deps = []
  assert.deepEqual(ids(follow(p)), ['plan', 'write'])
})
