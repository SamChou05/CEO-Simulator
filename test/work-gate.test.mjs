import assert from 'node:assert/strict'
import test from 'node:test'
import { decisionGroups } from '../src/attention/decisions.mjs'
import { workGate } from '../src/attention/workGate.mjs'

const task = (id, deps = [], extra) => ({ id, worker: id, deps, status: 'waiting', ...extra })
const request = (kind, task, extra) => ({ id: kind + ':' + task, kind, worker: task, task, at: 1, ...extra })
const project = (tasks, issues, extra) => ({ id: 'project', tasks, issues, messages: [], ...extra })
const gate = (p, id) =>
  workGate(
    p,
    p.tasks.find((t) => t.id === id),
  )

test('a single live mission decision directs all held owners and their dependent to the same issue', () => {
  const root = 'mission:identity-release'
  const denial = (task, extra) => ({ root, kind: 'mission', task, worker: task, ...extra })
  const budget = request('budget', 'release', { id: 'budget:' + root })
  const queued = ['release', 'ops', 'slot', 'other', 'changed'].map((id) =>
    task(id, [], { status: 'queued' }),
  )
  const p = project(
    [...queued, task('qa', ['release', 'ops']), task('active', [], { status: 'working' })],
    [budget],
    {
      usage: {
        waits: [
          denial('release'),
          denial('ops'),
          denial('ops'),
          denial('slot', { kind: 'capacity' }),
          denial('other', { root: 'mission:other' }),
          denial('changed', { worker: 'former' }),
          denial('active'),
        ],
      },
    },
  )
  const before = structuredClone(p)
  const [group] = decisionGroups([p])
  assert.deepEqual(
    group.tasks.map((t) => t.id),
    ['release', 'ops'],
  )
  for (const task of group.tasks)
    assert.deepEqual(workGate(p, task), { issue: budget, task: task.id, direct: true })
  assert.deepEqual(gate(p, 'qa'), { issue: budget, task: 'ops', direct: false })
  for (const id of ['slot', 'other', 'changed', 'active']) assert.equal(gate(p, id), undefined)
  assert.deepEqual(p, before)
  p.usage.waits.reverse()
  assert.equal(gate(p, 'qa').task, 'ops')
  p.usage.waits = [denial('ops')]
  assert.equal(gate(p, 'release'), undefined)
  assert.equal(gate(p, 'ops').direct, true)
  p.usage.waits = []
  assert.ok(p.tasks.every((t) => !workGate(p, t)))
  p.usage.waits = [denial('release')]
  budget.closed = 'Increased'
  assert.equal(gate(p, 'release'), undefined)
})

test('a direct gate wins, otherwise prefer permissions over reviews and questions over routine waits', () => {
  const permission = request('permission', 'ops', { at: 30 })
  const review = request('review', 'lead')
  const p = project(
    [
      task('qa', ['backend', 'ops']),
      task('backend', ['lead']),
      task('lead'),
      task('ops'),
      task('mobile', ['build', 'partner']),
      task('build', [], { status: 'working' }),
      task('partner'),
    ],
    [review, permission, request('question', 'partner')],
  )
  assert.deepEqual(gate(p, 'qa'), { issue: permission, task: 'ops', direct: false })
  assert.deepEqual(gate(p, 'backend'), { issue: review, task: 'lead', direct: false })
  assert.equal(gate(p, 'mobile').task, 'partner')
  p.issues.push(request('check', 'qa'))
  assert.equal(gate(p, 'qa').direct, true)
  p.issues.push(request('decision change', 'qa', { at: 0 }))
  assert.equal(gate(p, 'qa').issue.kind, 'decision change')
  p.issues.push(request('approval', 'qa', { at: 50 }))
  assert.equal(gate(p, 'qa').issue.kind, 'approval')
  for (const item of p.issues) if (item.task === 'qa' || item === permission) item.closed = 'Done'
  assert.deepEqual(gate(p, 'qa'), { issue: review, task: 'lead', direct: false })
})

test('only unresolved sender questions claim a delivery, held exchange or message budget', () => {
  const root = 'task:sender'
  const sender = task('sender')
  const question = {
    id: 'question',
    kind: 'question',
    state: 'sent',
    task: sender.id,
    from: sender.worker,
    to: 'peer',
  }
  const finding = { ...question, id: 'note', kind: 'message', task: 'other', from: 'other' }
  const p = project([sender, task('peer'), task('other'), task('downstream', ['sender'])], [], {
    messages: [question, finding],
  })
  p.usage = { waits: [{ worker: 'peer', kind: 'peer', root, message: question.id }] }
  for (const issue of [
    request('delivery', undefined, { message: question.id }),
    request('exchange', undefined, {
      message: finding.id,
      deliveries: [finding.id, question.id, question.id],
    }),
    request('budget', undefined, { id: 'budget:' + root, message: question.id }),
  ]) {
    p.issues = [{ ...issue, worker: 'peer' }]
    assert.deepEqual(gate(p, 'sender'), { issue: p.issues[0], task: 'sender', direct: true })
    assert.equal(gate(p, 'downstream').direct, false)
    assert.equal(gate(p, 'peer'), undefined)
    assert.equal(gate(p, 'other'), undefined)
    for (const stale of [{ state: 'acted' }, { dismissed: true }, { from: 'former' }]) {
      p.messages = [{ ...question, ...stale }, finding]
      assert.equal(gate(p, 'sender'), undefined)
      assert.equal(gate(p, 'downstream'), undefined)
    }
    p.messages = [question, finding]
  }
})

test('cycles, duplicate edges, committed code gates and delegated children keep the real source ID', () => {
  const question = request('question', 'owner')
  const p = project(
    [
      task('lead'),
      task('child', ['lead', 'client', 'client'], { parent: 'lead' }),
      task('client', [], { codeDeps: ['owner'] }),
      task('owner', ['client']),
      task('other', ['missing', 'dropped', 'done']),
      task('dropped', ['owner'], { status: 'cancelled' }),
      task('done', ['owner'], { status: 'completed' }),
    ],
    [question],
  )
  assert.deepEqual(gate(p, 'lead'), { issue: question, task: 'owner', direct: false })
  assert.equal(gate(p, 'owner').direct, true)
  assert.equal(gate(p, 'other'), undefined)
  assert.equal(gate(p, 'done'), undefined)
  p.issues.length = 0
  p.issues.push(request('review', 'other'))
  assert.equal(gate(p, 'lead'), undefined)
})

test('same-title questions, project IDs, worker-only alerts and stale owners cannot redirect work', () => {
  const first = request('question', 'a', { title: 'Which version?' })
  const second = request('question', 'b', { title: first.title })
  const p = project(
    [task('a'), task('b'), task('next', [], { worker: 'b' })],
    [
      first,
      second,
      request('permission', undefined, { worker: 'b' }),
      request('review', 'next', { worker: 'former' }),
    ],
  )
  assert.equal(gate(p, 'b').issue, second)
  assert.equal(gate(p, 'next'), undefined)
  assert.equal(workGate(p, undefined), undefined)
  assert.equal(workGate(p, task('missing')), undefined)
  assert.equal(workGate(p, task('b', [], { worker: 'former' })), undefined)
  const other = { ...p, id: 'other', issues: [] }
  assert.equal(gate(other, 'b'), undefined)
  second.closed = 'v1'
  assert.equal(gate(p, 'b'), undefined)
})

test('ties resolve by proximity, age and stable IDs independent of snapshot ordering', () => {
  const near = request('review', 'near', { at: 5 })
  const p = project(
    [task('qa', ['near', 'far', 'same']), task('near'), task('far', ['deep']), task('deep'), task('same')],
    [request('review', 'deep', { at: 1 }), request('review', 'same', { at: 5 }), near],
  )
  assert.equal(gate(p, 'qa').issue, near)
  p.issues.reverse()
  p.tasks.reverse()
  p.tasks.find((t) => t.id === 'qa').deps.reverse()
  assert.equal(gate(p, 'qa').issue, near)
  near.at = 6
  assert.equal(gate(p, 'qa').task, 'same')
  p.issues.push(request('permission', 'deep', { at: 9 }))
  assert.equal(gate(p, 'qa').task, 'deep')
})

test('enumerating live review candidates does not change primary gate priority', () => {
  const p = project(
    [task('suite', ['qa', 'docs']), task('qa'), task('docs')],
    [
      request('review', 'qa'),
      request('permission', 'docs'),
      request('check', 'suite', { closed: 'Done' }),
      request('approval', 'qa', { worker: 'former' }),
    ],
  )
  const before = gate(p, 'suite')
  const visited = []
  assert.deepEqual(
    workGate(p, p.tasks[0], (g) => visited.push(g.issue.id)),
    before,
  )
  assert.deepEqual(visited, ['review:qa', 'permission:docs'])
  assert.equal(before.issue.kind, 'permission')
})
