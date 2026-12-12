import assert from 'node:assert/strict'
import test from 'node:test'
import { workSignals } from '../src/overview/waits.mjs'

const now = 10_000
const task = (id, status = 'waiting', extra) => ({
  id,
  worker: 'w',
  title: 'Task ' + id,
  status,
  deps: [],
  at: 1,
  ...extra,
})
const message = (id, extra) => ({
  id,
  to: 'peer',
  from: 'w',
  kind: 'message',
  state: 'sent',
  text: 'Note ' + id,
  at: 1,
  ...extra,
})
const project = (tasks = [], messages = []) => ({
  id: 'api',
  workers: [
    { id: 'w', name: 'Nova' },
    { id: 'peer', name: 'Pip' },
  ],
  tasks,
  messages,
  events: [],
  issues: [],
})
const rows = (p) => workSignals([p], now)

test('paused recipients and paused owners have distinct routine waits with links to their queues', () => {
  const q = message('question', { kind: 'question', task: 'ask' })
  const p = project([task('ask'), task('other', 'queued', { worker: 'peer' })], [q])
  p.workers[1].queuePaused = true
  const waits = rows(p)
  assert.deepEqual(waits.map((s) => s.label).sort(), ['Agent queue paused', 'Recipient queue paused'])
  for (const signal of waits) {
    assert.ok(signal.routine)
    assert.deepEqual(signal.secondary.panel, { kind: 'thread', id: 'peer' })
  }
  q.state = 'received'
  assert.equal(rows(p).find((s) => s.worker === 'w').label, 'Waiting for reply')
  p.paused = true
  assert.match(rows(p).find((s) => s.worker === 'peer').detail, /also paused/)
  p.tasks[1].waitReason = 'Missing commit'
  assert.equal(rows(p).find((s) => s.worker === 'peer').label, 'Checkout blocked')
})

test('prioritizes confirmed interruptions and deadlines over waits with stable project-local links', () => {
  const stopped = { id: 'turn', worker: 'peer', status: 'interrupted', reason: 'Disconnected', endedAt: 10 }
  const p = project(
    [
      task('z', 'queued'),
      task('active', 'working'),
      task('wait'),
      task('failed', 'failed', { attempts: [{ ...stopped, worker: 'w', status: 'failed', endedAt: 9 }] }),
      task('late', 'queued', { deadline: now - 1 }),
      task('near', 'waiting', { dueAt: now + 100 }),
      task('later', 'queued', { dueAt: now + 7_200_000 }),
    ],
    [message('failed', { attempt: 'turn', attempts: [stopped], state: 'received' })],
  )
  const other = { ...project([task('wait')]), id: 'web' }
  const before = structuredClone(p)
  const signals = workSignals([p, other], now)
  assert.deepEqual(
    signals.map((s) => s.label),
    ['Failed', 'Message interrupted', 'Overdue', 'Due soon', 'Waiting', 'Waiting'],
  )
  assert.equal(new Set(signals.map((s) => s.key)).size, 6)
  assert.deepEqual(signals[1].panel, { kind: 'message', id: 'failed' })
  assert.equal(signals[1].at, 10)
  assert.equal(signals[1].detail, 'Disconnected')
  assert.equal(signals[0].secondary.panel.id, 'w')
  assert.ok(signals.slice(0, 4).every((s) => !s.routine))
  assert.deepEqual(workSignals([other, p], now), signals)
  assert.deepEqual(p, before)
})

test('open decisions claim their task or delivery and stale attempt evidence stays out', () => {
  const p = project(
    [
      task('blocked', 'blocked'),
      task('prior', 'interrupted', { attempts: [{ status: 'failed', worker: 'w', reason: 'Old' }] }),
    ],
    [
      message('check', { failed: true }),
      message('ended', { failed: true, state: 'acted' }),
      message('gone', { failed: true, dismissed: true }),
      message('retry', { attempt: 'later', attempts: [{ id: 'old', worker: 'peer', status: 'failed' }] }),
    ],
  )
  p.issues = [{ task: 'blocked', message: 'check' }]
  assert.deepEqual(
    rows(p).map((r) => r.label),
    ['Interrupted'],
  )
  assert.doesNotMatch(rows(p)[0].detail, /Old/)
  p.issues[0].closed = 'Dismiss'
  assert.deepEqual(
    rows(p).map((r) => r.label),
    ['Delivery failed', 'Interrupted', 'Blocked'],
  )
})

test('uses the actual hold and budget root, including deliveries, without duplicating inbox decisions', () => {
  const p = project(
    [task('child', 'queued'), task('slot', 'queued', { worker: 'peer' })],
    [message('q'), message('resume', { to: 'w' })],
  )
  p.usage = {
    waits: [
      {
        kind: 'turns',
        worker: 'w',
        root: 'task:root',
        task: 'child',
        message: 'resume',
        reason: 'Team limit reached',
      },
      { kind: 'peer', worker: 'peer', root: 'message:source', message: 'q', reason: 'Peer limit reached' },
      { kind: 'capacity', worker: 'peer', task: 'slot', root: 'task:slot', reason: 'Waiting for a slot' },
    ],
  }
  assert.deepEqual(
    rows(p).map((r) => [r.panel.id, r.detail, r.secondary.panel, !!r.routine]),
    [
      ['q', 'Peer limit reached', { kind: 'usage', id: 'budget:message:source' }, false],
      ['child', 'Team limit reached', { kind: 'usage', id: 'budget:task:root' }, false],
      ['slot', 'Waiting for a slot', { kind: 'usage' }, true],
    ],
  )
  p.issues.push(
    { id: 'budget:message:source', kind: 'budget' },
    { id: 'budget:task:root', kind: 'budget', task: 'child' },
  )
  assert.deepEqual(
    rows(p).map((r) => r.panel.id),
    ['slot'],
  )
  p.usage.waits = []
  assert.deepEqual(rows(p), [])
})

test('distinguishes an active verification from a checkout hold and a cancelled prerequisite', () => {
  const p = project([
    task('missing', 'waiting', { waitReason: 'Missing commit 6fab', codeDeps: ['base'], deps: ['base'] }),
    task('base', 'completed'),
    task('checking', 'waiting', { codeDeps: ['base'], deps: ['base'] }),
    task('broken', 'waiting', { deps: ['cancelled'] }),
    task('cancelled', 'cancelled'),
    task('lead', 'waiting', { deps: ['child', 'api', 'base'] }),
    task('child', 'cancelled', { parent: 'lead' }),
    task('api', 'working'),
  ])
  p.workers[0].run = { task: 'checking', checking: true }
  const result = rows(p)
  assert.deepEqual(
    result.map((r) => r.label),
    ['Prerequisite cancelled', 'Checkout blocked', 'Checking code', 'Waiting on work'],
  )
  assert.deepEqual(result[0].secondary.panel, { kind: 'task', id: 'broken', tab: 'edit' })
  assert.deepEqual(result[1].secondary.panel, { kind: 'git', worker: 'w' })
  assert.equal(result[1].detail, 'Missing commit 6fab')
  assert.equal(result[3].detail, 'Waiting for “Task api”.')
  assert.deepEqual(result[3].secondary.panel, { kind: 'task', id: 'api' })
  assert.ok(result.slice(2).every((r) => r.routine))
})

test('links outstanding peer questions and avoids repeating a failed delivery as a routine wait', () => {
  const question = message('question', { kind: 'question', task: 'ask', state: 'received' })
  const p = project(
    [task('ask'), task('ready', 'queued')],
    [{ ...question, id: 'old', state: 'acted' }, question],
  )
  assert.deepEqual(rows(p)[0].secondary.panel, { kind: 'message', id: 'question' })
  assert.match(rows(p)[0].detail, /Pip/)
  question.state = 'sent'
  assert.equal(rows(p)[0].label, 'Awaiting delivery')
  question.failed = true
  assert.deepEqual(
    rows(p).map((s) => s.label),
    ['Delivery failed'],
  )
  p.issues = [{ message: 'question', kind: 'delivery' }]
  assert.deepEqual(rows(p), [])
  question.dismissed = true
  p.paused = true
  assert.deepEqual(
    rows(p).map((s) => s.label),
    ['Queue paused', 'Queue paused'],
  )
})

test('a failed peer turn leaves independent checkout and deadline evidence visible', () => {
  const p = project(
    [
      task('ask', 'waiting', { waitReason: 'Missing commit' }),
      task('other', 'working', { waitReason: 'Old' }),
    ],
    [
      message('q', {
        kind: 'question',
        task: 'ask',
        state: 'received',
        attempt: 'turn',
        attempts: [{ id: 'turn', worker: 'peer', status: 'failed', reason: 'Timed out' }],
      }),
    ],
  )
  assert.deepEqual(
    rows(p).map((s) => s.label),
    ['Message turn failed', 'Checkout blocked'],
  )
  delete p.tasks[0].waitReason
  p.tasks[0].dueAt = now
  assert.deepEqual(
    rows(p).map((s) => s.label),
    ['Message turn failed', 'Overdue'],
  )
})

test('a running local check links to its receipt and only holds queued work in the same checkout', () => {
  const run = { id: 'latest', status: 'running', worker: 'w', cwd: '/repo', name: 'lint' }
  const p = project([
    task('gate', 'waiting', { requireCheck: true, checkRuns: [run] }),
    task('other', 'queued', { worker: 'peer' }),
    task('independent', 'queued', { worker: 'isolated' }),
  ])
  p.cwd = '/repo'
  p.workers.push({ id: 'isolated', cwd: '/branch' })
  const signals = rows(p)
  assert.deepEqual(
    signals.map((r) => [r.panel.id, r.label]),
    [
      ['gate', 'Check running'],
      ['other', 'Waiting for check'],
    ],
  )
  for (const row of signals) {
    assert.ok(row.routine)
    assert.deepEqual(row.secondary.panel, { kind: 'task', id: 'gate', tab: 'checks', source: 'latest' })
  }
  p.tasks[0].checkRuns.push({ ...run, id: 'newer', status: 'cancelled' })
  p.issues = [{ kind: 'check', id: 'task-check:gate', worker: 'w', task: 'gate' }]
  assert.deepEqual(rows(p), [])
})

test('dispatch verification of a passed check makes no commit claim without code prerequisites', () => {
  const t = task('release', 'waiting', { requireCheck: true, codeDeps: [] })
  const p = project([t])
  p.workers[0].run = { task: t.id, checking: true }
  const [check] = rows(p)
  assert.equal(check.label, 'Verifying check')
  assert.doesNotMatch(check.detail, /commit/)
  assert.deepEqual(check.secondary.panel, { kind: 'task', id: t.id, tab: 'checks' })
  t.codeDeps = ['api']
  t.deps = ['api']
  p.tasks.push(task('api', 'completed'))
  assert.match(rows(p)[0].detail, /commits and the required check/)
})
