import assert from 'node:assert/strict'
import test from 'node:test'
import { budgetProgress } from '../src/usage/progress.mjs'

const task = (id, status, worker, parent) => ({ id, title: id, status, worker, parent, deps: [] })
const taskRoot = (id, turns, peer = 0) => ({ root: 'task:' + id, task: id, turns, total: turns, peer })
const messageRoot = (id, turns, peer = 0) => ({
  root: 'message:' + id,
  message: id,
  turns,
  total: turns,
  peer,
})

// The coordinator reports one lifetime total per root, even if several
// descendants are active. No worker totals should be added to those counts.
function fixture() {
  const workers = ['Lead', 'Web', 'API', 'QA'].map((name) => ({ id: name, name }))
  const p = {
    workers,
    tasks: [
      task('launch', 'waiting', 'Lead'),
      task('build', 'waiting', 'Web', 'launch'),
      task('handlers', 'working', 'API', 'build'),
      task('tests', 'working', 'QA', 'build'),
    ],
    messages: [],
  }
  workers[2].run = { task: 'handlers', turn: 'one' }
  workers[3].run = { task: 'tests', turn: 'two' }
  const usage = {
    limits: { concurrent: 2, turns: 10, peer: 4 },
    roots: [taskRoot('launch', 5, 1)],
    workers: workers.map(({ id, run }) => ({ worker: id, active: !!run, turns: id === 'Lead' ? 2 : 1 })),
    waits: [],
  }
  return { p, usage }
}

test('two active grandchildren share one unchanged root and its original owner', () => {
  const { p, usage } = fixture()
  const initial = structuredClone({ p, usage })
  const rows = budgetProgress(p, usage)
  assert.equal(rows.length, 1)
  const [row] = rows
  assert.equal(row.root, usage.roots[0])
  assert.equal(row.root.turns, 5)
  assert.equal(row.task, p.tasks[0])
  assert.equal(row.owner, p.workers[0])
  assert.ok(row.active && row.highlight)
  assert.ok(!row.near && !row.atLimit && !row.held)
  assert.deepEqual({ p, usage }, initial)
  assert.deepEqual(budgetProgress(p, { ...usage, roots: [] }), [])

  // An in-turn question can block the assignment while the turn stays live.
  p.tasks[2].status = p.tasks[3].status = 'blocked'
  assert.equal(budgetProgress(p, usage)[0].active, true)

  // Simulated turns have working tasks but no provider runs.
  p.demo = true
  p.tasks[2].status = 'working'
  for (const w of p.workers) delete w.run
  assert.equal(budgetProgress(p, usage)[0].active, true)
})

test('only current allowances contribute to the 80 percent, last-turn and exhausted indicators', () => {
  const { p, usage } = fixture()
  for (const [turns, peer, caps, near, atLimit] of [
    [7, 2, [10, 4], false, false],
    [8, 0, [10, 4], true, false],
    [2, 0, [3, 4], true, false],
    [3, 3, [10, 4], true, false],
    [9, 8, [20, 10], true, false],
    [10, 0, [10, 4], false, true],
    [6, 5, [10, 4], false, true],
    [8, 4, [10, 4], true, true],
    [0, 0, [1, 1], false, false],
    [100, 99, [0, 0], false, false],
    [8, 0, [10, 0], true, false],
  ]) {
    const root = { ...taskRoot('launch', turns, peer), total: 500 }
    const limits = { concurrent: 2, turns: caps[0], peer: caps[1] }
    const [row] = budgetProgress(p, { ...usage, limits, roots: [root] })
    assert.deepEqual([row.near, row.atLimit], [near, atLimit], JSON.stringify({ turns, peer, caps }))
  }
})

test('delivery turns follow captured message lineage, delegated tasks or standalone messages', () => {
  const { p, usage } = fixture()
  p.tasks.forEach((t) => (t.status = 'completed'))
  p.workers[3].run = null
  usage.workers[3].active = false
  p.workers[2].run = { delivery: 'reply', turn: 'delivery-turn' }
  const origin = { id: 'launch', text: 'Start a review', to: 'Web', state: 'acted' }
  const reply = {
    id: 'reply',
    text: 'Ready to review',
    to: 'API',
    state: 'received',
    task: 'tests',
    usageRoot: 'message:launch',
  }
  p.messages = [origin, reply]
  usage.roots.push(messageRoot('launch', 2, 1))
  const [active, idle] = budgetProgress(p, usage)
  assert.equal(active.root.root, 'message:launch')
  assert.equal(active.message, origin)
  assert.equal(active.owner, p.workers[1])
  assert.ok(active.active && active.highlight)
  assert.equal(idle.root.root, 'task:launch')
  assert.ok(!idle.active && !idle.highlight)

  // A resumed assignment takes precedence over the accompanying delivery.
  p.workers[2].run.task = 'handlers'
  assert.deepEqual(
    budgetProgress(p, usage)
      .filter((row) => row.active)
      .map((row) => row.root.root),
    ['task:launch'],
  )
  delete p.workers[2].run.task
  delete reply.usageRoot
  const [resumed] = budgetProgress(p, usage)
  assert.equal(resumed.root.root, 'task:launch')
  assert.ok(resumed.active)
  p.workers[2].run = null
  p.workers[1].run = { delivery: 'launch' }
  usage.workers[2].active = false
  usage.workers[1].active = true
  const [standalone] = budgetProgress(p, usage)
  assert.equal(standalone.root.root, 'message:launch')
  assert.ok(standalone.active)
})

test('multiple decision waits collapse per root while capacity alone requires no decision', () => {
  const { p, usage } = fixture()
  p.workers.push({ id: 'Editor', name: 'Editor' })
  usage.workers.push({ worker: 'Editor', active: false, turns: 0 })
  p.tasks.push(task('docs', 'completed', 'Lead'), task('polish', 'queued', 'Web', 'launch'))
  usage.roots.push(taskRoot('docs', 8, 4))
  p.messages = ['Lead', 'Editor'].map((to) => ({
    id: 'handoff-' + to,
    state: 'sent',
    from: 'API',
    to,
    usageRoot: 'task:docs',
  }))
  usage.waits = [
    { root: 'task:launch', kind: 'capacity', worker: 'Web', task: 'polish' },
    { root: 'task:docs', kind: 'peer', worker: 'Lead', message: 'handoff-Lead' },
    { root: 'task:docs', kind: 'peer', worker: 'Editor', message: 'handoff-Editor' },
  ]
  const rows = budgetProgress(p, usage)
  assert.equal(rows.length, 2)
  const [decision, running] = rows
  assert.equal(decision.root.root, 'task:docs')
  assert.ok(decision.held && !decision.highlight)
  assert.ok(!running.held && running.highlight)
  const refreshed = structuredClone(usage)
  refreshed.waits = []
  Object.assign(refreshed.roots[1], { turns: 0, peer: 0 })
  const renewed = budgetProgress(p, refreshed).find((row) => row.root.task === 'docs')
  assert.ok(!renewed.held && !renewed.near && !renewed.atLimit && !renewed.highlight)
  assert.equal(renewed.root.total, 8)
  assert.equal(decision.root.turns, 8)
})

test('completed work stops highlighting unless a descendant or pending delivery can use a turn', () => {
  const { p, usage } = fixture()
  p.workers.forEach((w) => (w.run = null))
  usage.workers.forEach((w) => (w.active = false))
  p.tasks.forEach((t) => (t.status = 'completed'))
  usage.roots = [taskRoot('launch', 8)]
  const highlighted = () => budgetProgress(p, usage)[0].highlight
  assert.equal(highlighted(), false)
  for (const status of ['queued', 'waiting', 'blocked', 'interrupted', 'failed']) {
    p.tasks[3].status = status
    assert.equal(highlighted(), true, status)
  }
  p.tasks[3].status = 'cancelled'
  assert.equal(highlighted(), false)
  usage.roots = [taskRoot('launch', 10)]
  assert.equal(highlighted(), false)
  const pending = { id: 'msg', to: 'API', state: 'sent', usageRoot: 'task:launch' }
  p.messages.push(pending)
  assert.equal(highlighted(), true)
  for (const change of [{ dismissed: true }, { failed: true }, { state: 'received' }, { state: 'acted' }]) {
    p.messages = [{ ...pending, ...change }]
    assert.equal(highlighted(), false)
  }
})

test('deferred context and in-flight steering do not keep a completed sender in budget progress', () => {
  const { p, usage } = fixture()
  p.tasks = [task('launch', 'completed', 'Lead'), task('other', 'working', 'API')]
  p.workers[3].run = null
  usage.workers[3].active = false
  p.workers[2].run = { task: 'other', key: 'recipient-run', turn: 'one' }
  const finding = { id: 'note', state: 'sent', from: 'Lead', to: 'API', usageRoot: 'task:launch' }
  usage.roots = [taskRoot('launch', 1), taskRoot('other', 1)]
  const visible = () =>
    budgetProgress(p, usage)
      .filter((r) => r.highlight)
      .map((r) => r.root.task)
  for (const turns of [1, 2]) {
    usage.limits.turns = turns
    for (const delivery of [{ defer: true }, { attempt: 'recipient-run' }]) {
      p.messages = [{ ...finding, ...delivery }]
      assert.deepEqual(visible(), ['other'])
      assert.equal(budgetProgress(p, usage).length, 2)
      p.messages.push({ ...finding, id: 'immediate', to: 'QA' })
      assert.deepEqual(visible(), ['launch', 'other'])
    }
  }
  // A dedicated delivery still owns a turn while confirmation is pending.
  p.messages = [{ ...finding, attempt: 'delivery-run', to: 'QA' }]
  p.workers[3].run = { delivery: finding.id, key: 'delivery-run' }
  usage.workers[3].active = true
  assert.deepEqual(visible(), ['launch', 'other'])
})

test('priority is stable within decisions, live warnings, active work and historical rows', () => {
  const { p, usage } = fixture()
  p.tasks.push(task('warn', 'waiting', 'Lead'), task('spent', 'queued', 'Web'))
  p.messages.push({ id: 'pending', state: 'sent', to: 'Lead', text: 'Check this' })
  usage.roots = [
    taskRoot('removed', 10),
    taskRoot('launch', 5),
    taskRoot('warn', 8),
    messageRoot('forgotten', 1),
    messageRoot('pending', 6, 4),
    taskRoot('spent', 10),
  ]
  usage.waits = [{ root: 'task:spent', kind: 'turns', worker: 'Web', task: 'spent' }]
  const rows = budgetProgress(p, usage)
  assert.deepEqual(
    rows.map((r) => r.root.root),
    ['task:spent', 'task:warn', 'message:pending', 'task:launch', 'task:removed', 'message:forgotten'],
  )
  for (const orphan of rows.slice(-2)) {
    assert.equal(orphan.owner, undefined)
    assert.ok(!orphan.active && !orphan.highlight && !orphan.held)
  }
})

test('a legacy reply follows the question even when the respondent had another assignment', () => {
  const { p, usage } = fixture()
  p.tasks.forEach((t) => (t.status = 'completed'))
  p.tasks.push(task('other', 'completed', 'Web'))
  usage.roots.push(taskRoot('other', 2))
  p.messages = [
    { id: 'reply', replyTo: 'question', task: 'other', state: 'received' },
    { id: 'question', task: 'handlers', state: 'acted' },
  ]
  p.workers[2].run = { delivery: 'reply' }
  p.workers[3].run = null
  const rows = budgetProgress(p, usage)
  assert.deepEqual(
    rows.filter((r) => r.active).map((r) => r.root.task),
    ['launch'],
  )
})
