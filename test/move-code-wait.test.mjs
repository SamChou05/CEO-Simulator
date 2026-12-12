import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { verifyHandoff } from '../server/handoffs.mjs'
import { missionStalls } from '../src/missions/ProgressStalls.mjs'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/office/connections.ts', import.meta.url))],
  format: 'esm',
  bundle: true,
  write: false,
})
const { connections, waitingForCode, waitHint } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

function fixture() {
  const task = {
    id: 'verify',
    title: 'Verify',
    worker: 'qa',
    status: 'waiting',
    deps: [],
    moveCommit: { worker: 'qa', attempt: 'old', revision: 'a'.repeat(40) },
    waitReason: 'Integrate the required commit and recheck this checkout.',
    attempts: [{ id: 'old', worker: 'dev', status: 'interrupted' }],
  }
  const p = {
    workers: [
      { id: 'qa', name: 'Alex' },
      { id: 'dev', name: 'Alex' },
      { id: 'docs', name: 'Bea' },
    ],
    issues: [],
    messages: [],
    tasks: [task],
  }
  const mission = { steps: [{ task: 'verify' }, { task: 'ship' }] }
  return { p, task, stalls: () => missionStalls(p, mission) }
}

test('a move is a receiving checkout wait, never a dependency on the interrupted attempt', () => {
  const { p, task, stalls } = fixture()
  assert.equal(waitingForCode(p, task), true)
  assert.deepEqual(connections(p), [])
  const panel = { kind: 'task', id: 'verify' }
  assert.deepEqual(waitHint(p, task).target, panel)
  p.tasks.push({ id: 'ship', title: 'Publish', worker: 'docs', status: 'waiting', deps: ['verify'] })
  const { items, affected } = stalls()
  assert.equal(affected, 2)
  assert.equal(items.length, 1)
  assert.equal(items[0].owner, 'Alex (qa)')
  assert.equal(items[0].cause, 'Reassignment commit')
  assert.deepEqual(items[0].panel, panel)
  assert.deepEqual(items[0].stages, [1, 2])
  assert.deepEqual(
    connections(p).map((pair) => pair.links.map((l) => [l.a, l.b])),
    [[['qa', 'docs']]],
  )
  delete task.waitReason
  p.workers[0].run = { task: 'verify', checking: true }
  assert.equal(waitingForCode(p, task), false)
  assert.equal(waitHint(p, task), undefined)
  assert.deepEqual(stalls().items, [])
  task.status = 'working'
  task.attempts.push({ id: 'new', worker: 'qa', status: 'working', moveCommit: task.moveCommit })
  delete task.moveCommit
  assert.equal(waitingForCode(p, task), false)
  assert.deepEqual(stalls().items, [])
})

test('combined holds preserve only real edges and do not guess which required commit is missing', () => {
  const { p, task, stalls } = fixture()
  const build = { id: 'build', title: 'Compile', worker: 'docs', status: 'working', deps: [] }
  p.tasks.push(build)
  task.deps = task.codeDeps = ['build']
  const links = () => connections(p).flatMap((pair) => pair.links)
  assert.equal(waitingForCode(p, task), false)
  assert.equal(links()[0].state, 'Dependency')
  assert.deepEqual(waitHint(p, task).target, { kind: 'task', id: 'build' })
  assert.deepEqual(stalls().items, [])
  build.status = 'cancelled'
  assert.equal(waitingForCode(p, task), false)
  assert.equal(links()[0].target.tab, 'edit')
  build.status = 'completed'
  assert.equal(waitingForCode(p, task), true)
  const [link] = links()
  assert.equal(links().length, 1)
  assert.deepEqual([link.a, link.b], ['docs', 'qa'])
  assert.equal(link.waits, undefined)
  assert.match(link.heading, /completed task/)
  assert.doesNotMatch(link.heading, /needs code|waiting on/)
  assert.match(waitHint(p, task).text, /Reassignment commit and code prerequisites/)
  assert.deepEqual(link.target, { kind: 'task', id: 'verify' })
  task.status = 'queued'
  delete task.waitReason
  assert.equal(waitingForCode(p, task), false)
  assert.deepEqual(links(), [])
  assert.deepEqual(stalls().items, [])
})

test('a required check, another owner or a historical pin is not a recheck prompt', () => {
  const { p, task, stalls } = fixture()
  task.requireCheck = true
  task.checkRuns = [{ worker: 'qa', status: 'running' }]
  assert.equal(waitingForCode(p, task), false)
  assert.deepEqual(stalls().items, [])
  assert.equal(waitHint(p, task).text, 'Project check running')
  task.checkRuns = []
  task.moveCommit.worker = 'dev'
  assert.equal(waitingForCode(p, task), false)
  assert.equal(stalls().items[0].label, 'Review prerequisites')
  task.moveCommit.worker = 'qa'
  task.status = 'completed'
  assert.equal(waitingForCode(p, task), false)
  assert.equal(waitHint(p, task), undefined)
  assert.deepEqual(stalls().items, [])
})

test('a cancelled child can report back but cannot supply code to a reassigned lead', async () => {
  const { p, task, stalls } = fixture()
  const child = {
    id: 'build',
    parent: task.id,
    title: 'Build',
    worker: 'docs',
    status: 'cancelled',
    deps: [],
  }
  p.tasks.push(child)
  task.deps = task.codeDeps = [child.id]
  task.waitReason = (await verifyHandoff(p, task, '/fixture')).reason
  assert.match(task.waitReason, /cannot provide a verified commit/)
  const edit = { kind: 'task', id: task.id, tab: 'edit' }
  for (const pin of [undefined, task.moveCommit]) {
    task.moveCommit = pin
    assert.equal(waitingForCode(p, task), false)
    assert.deepEqual(connections(p), [])
    assert.deepEqual(
      stalls().items.map(({ label, panel }) => [label, panel]),
      [['Edit prerequisites', edit]],
    )
    assert.deepEqual(waitHint(p, task).target, edit)
    assert.match(waitHint(p, task).text, /Build.*Edit prerequisites/)
  }
  delete task.waitReason
  assert.deepEqual(waitHint(p, task).target, edit)
  task.codeDeps = []
  assert.deepEqual(stalls().items, [])
  assert.equal(waitHint(p, task), undefined)
  assert.deepEqual(connections(p), [])
  task.waitReason = 'Integrate the required commit and recheck this checkout.'
  assert.equal(stalls().items[0].cause, 'Reassignment commit')
  assert.deepEqual(waitHint(p, task).target, { kind: 'task', id: task.id })
  assert.deepEqual(connections(p), [])
})
