import assert from 'node:assert/strict'
import test from 'node:test'
import { missionStalls } from '../src/missions/ProgressStalls.mjs'

function task(id, status, deps = [], worker = id) {
  return { id, status, deps, worker, title: 'Task ' + id }
}
function issue(id, kind, t) {
  return { id, kind, task: t.id, worker: t.worker, title: 'Request', at: 1 }
}
function fixture(stages, external = []) {
  const tasks = [...stages, ...external]
  const workers = [...new Set(tasks.map((t) => t.worker))].map((id) => ({ id, name: id }))
  const p = { tasks, workers, issues: [], messages: [] }
  const mission = { steps: stages.map((t) => ({ task: t.id })) }
  return { p, read: (thread) => missionStalls(p, mission, thread) }
}

test('multiple live causes count each affected stage once, even with external code gates and a diamond', () => {
  const base = task('base', 'blocked')
  const a = task('a', 'waiting', ['base'])
  a.codeDeps = ['base']
  const b = task('b', 'waiting', ['base'])
  const check = task('test', 'waiting', ['a', 'b'])
  const done = task('done', 'completed', ['a'])
  const { p, read } = fixture([a, b, check, done, task('later', 'waiting', ['done'])], [base])
  p.issues = [
    issue('input', 'input', base),
    issue('permission', 'permission', base),
    issue('check', 'check', check),
    { ...issue('wrong-owner', 'review', base), worker: 'other' },
    { ...issue('closed', 'review', base), closed: 'Accepted' },
    issue('stale', 'check', done),
  ]
  const before = structuredClone(p)
  const result = read()
  assert.equal(result.affected, 3)
  assert.equal(result.gates.get('a').issue.id, 'permission')
  assert.equal(result.gates.get('test').issue.id, 'check')
  assert.deepEqual(
    result.items.map((x) => [x.panel, x.stages]),
    [
      [{ kind: 'issue', id: 'input' }, [1, 2, 3]],
      [{ kind: 'issue', id: 'permission' }, [1, 2, 3]],
      [{ kind: 'task', id: 'test', tab: 'checks' }, [3]],
    ],
  )
  assert.deepEqual(p, before)
})

test('a dismissed interruption still needs recovery even when a child has a separate decision', () => {
  const parent = task('lead', 'interrupted')
  const child = { ...task('child', 'blocked'), parent: parent.id }
  const { p, read } = fixture([parent, task('ship', 'waiting', ['lead'])], [child])
  p.issues = [issue('resume', 'interrupted', parent), issue('approve', 'permission', child)]
  assert.deepEqual(
    read()
      .items.map((x) => x.panel.id)
      .sort(),
    ['approve', 'resume'],
  )
  p.issues[0].closed = 'Dismissed'
  const summary = read()
  assert.deepEqual(summary.items.find((x) => x.label === 'Interrupted').panel, { kind: 'task', id: 'lead' })
  assert.deepEqual(summary.items.find((x) => x.panel.id === 'approve').stages, [1, 2])
  assert.equal(summary.affected, 2)
  parent.status = 'completed'
  assert.equal(read().items.length, 0)
})

test('cancelled children report back to their own lead, broken dependencies link to the affected editor', () => {
  const child = { ...task('child', 'cancelled'), parent: 'lead' }
  const { p, read } = fixture(
    [
      task('lead', 'waiting', ['child']),
      task('other', 'waiting', ['child']),
      task('missing', 'waiting', ['gone']),
      task('verify', 'waiting', ['other']),
      task('checkout', 'waiting'),
    ],
    [child],
  )
  p.tasks[4].waitReason = 'Missing commit'
  assert.deepEqual(
    read().items.map((x) => [x.panel, x.stages]),
    [
      [{ kind: 'task', id: 'other', tab: 'edit' }, [2, 4]],
      [{ kind: 'task', id: 'missing', tab: 'edit' }, [3]],
      [{ kind: 'task', id: 'checkout' }, [5]],
    ],
  )
})

test('question and queued assignments share one paused recipient, unrelated and reserved starts stay separate', () => {
  const sender = task('ask', 'waiting')
  const queued = task('queue', 'queued', [], 'peer')
  const reserved = task('reserve', 'waiting', [], 'peer')
  const { p, read } = fixture([sender, queued, reserved, task('run', 'working', [], 'peer')])
  p.workers[1].queuePaused = true
  p.workers[1].run = { task: 'reserve', checking: true }
  p.messages = [{ id: 'q', from: 'ask', to: 'peer', kind: 'question', state: 'sent', task: 'ask' }]
  const [pause] = read().items
  assert.deepEqual(pause.panel, { kind: 'thread', id: 'peer' })
  assert.deepEqual(pause.stages, [1, 2])
  p.messages[0].attempt = 'delivering'
  assert.deepEqual(read().items[0].stages, [2])
  p.messages[0].state = 'acted'
  queued.status = 'completed'
  assert.deepEqual(read().items, [])
})

test('thread permission is actionable only at the live queue head, an unrelated review cannot replace it', () => {
  const other = task('other', 'queued', [], 'w')
  const head = task('head', 'queued', [], 'w')
  const { p, read } = fixture([head, task('behind', 'queued', [], 'w')], [other])
  const permission = { id: 'allow', worker: 'w', kind: 'permission', title: 'Allow command' }
  p.issues = [issue('unrelated', 'review', other), permission]
  const [target] = read([permission]).items
  assert.deepEqual(target.panel, { kind: 'issue', id: 'allow' })
  assert.deepEqual(target.stages, [1])
  p.tasks.unshift(p.tasks.pop())
  assert.deepEqual(read([permission]).items, [])
})

test('prior failed checks, live verification, full meters and ordinary capacity waits are not interventions', () => {
  const checked = {
    ...task('checks', 'waiting'),
    requireCheck: true,
    checkRuns: [
      { id: 'first', status: 'failed' },
      { id: 'new', status: 'passed' },
    ],
  }
  const { p, read } = fixture([
    checked,
    task('queued', 'queued'),
    task('done', 'completed'),
    task('cancelled', 'cancelled'),
  ])
  p.workers[0].run = { checking: true, task: 'checks' }
  p.usage = { waits: [{ kind: 'capacity', task: 'queued', worker: 'queued', root: 'task:queued' }] }
  p.issues = [issue('budget:task:queued', 'budget', p.tasks[1]), issue('stale', 'failed', p.tasks[2])]
  assert.deepEqual(read().items, [])
  checked.status = 'failed'
  assert.deepEqual(
    read().items.map((x) => x.panel),
    [{ kind: 'task', id: 'checks' }],
  )
})
