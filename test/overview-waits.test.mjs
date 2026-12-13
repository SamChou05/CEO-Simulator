import assert from 'node:assert/strict'
import test from 'node:test'
import { withRecipientResumes } from '../server/recipient-resume.mjs'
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

function pausedReply(extra = {}, byUser = false) {
  const question = message('q', { kind: 'question', task: 'ask', state: 'acted', result: 'Use v2' })
  const reply = message('r', {
    from: 'peer',
    to: 'w',
    replyTo: question.id,
    resume: question.task,
    text: question.result,
    at: 2,
  })
  const p = { ...project([task('ask', 'queued')], [reply, question]), ...extra }
  p.workers[0].queuePaused = true
  if (byUser) {
    p.workers[1].name = p.workers[0].name
    reply.createdByUser = question.actedByUser = true
  }
  p.messages = withRecipientResumes(p, p.messages, {})
  assert.ok(p.messages[0].resumeVersion)
  return p
}

test('one paused return delivery keeps the task primary and opens the exact reply in its project', () => {
  const p = pausedReply({ paused: true })
  const other = pausedReply({ id: 'web' }, true)
  other.tasks.push(task('second', 'queued'))
  const signals = workSignals([p, other], now)
  assert.equal(signals.length, 3)
  const [local, remote, fallback] = signals
  for (const row of [local, remote]) {
    assert.equal(row.label, 'Agent queue paused')
    assert.ok(row.routine)
    assert.deepEqual(row.panel, { kind: 'task', id: 'ask' })
    assert.deepEqual(row.secondary, { label: 'Open reply', panel: { kind: 'message', id: 'r' } })
    assert.doesNotMatch(row.detail, /Use v2/)
  }
  assert.equal(local.project, p)
  assert.match(local.detail, /Reply from Pip.*project queue is also paused/)
  assert.equal(remote.project, other)
  assert.match(remote.detail, /You replied on behalf of Nova \(peer\)/)
  assert.doesNotMatch(remote.detail, /also paused/)
  assert.equal(fallback.panel.id, 'second')
  assert.equal(fallback.secondary.label, 'Open thread')
})

test('paused reply shortcuts fail closed on stale, unrelated, claimed and ambiguous evidence', () => {
  const seed = pausedReply()
  for (const mutate of [
    (p) => (p.demo = true),
    (p) => (p.activityStale = true),
    (p) => (p.storageHold = { id: 'hold' }),
    (p) => (p.workers[0].run = { turn: 'live' }),
    (p) => (p.workers[0].threadAccountMismatch = true),
    (p) => p.workers.push({ ...p.workers[1] }),
    (p) => (p.messages[0].resumeVersion = undefined),
    (p) => (p.messages[0].resumeVersion = 'old'),
    (p) => (p.messages[0].resume = undefined),
    (p) => (p.messages[0].resume = 'elsewhere'),
    (p) => (p.messages[0].replyTo = undefined),
    (p) => (p.messages[0].attempt = 'started'),
    (p) => (p.messages[0].state = 'acted'),
    (p) => (p.messages[0].state = 'received'),
    (p) => (p.messages[0].dismissed = true),
    (p) => (p.messages[0].result = 'Handled'),
    (p) => (p.messages[0].id = 'bad id'),
    (p) => (p.messages[0].text = p.messages[1].result = ''),
    (p) => (p.messages[0].defer = true),
    (p) => (p.messages[0].from = 'wrong'),
    (p) => (p.messages[1].result = 'different'),
    (p) => p.issues.push({ message: 'q' }),
    (p) => p.issues.push({ deliveries: ['r'] }),
    (p) => p.messages.push({ ...p.messages[0] }),
    (p) => p.messages.push({ ...p.messages[1] }),
    (p) => p.messages.push({ ...p.messages[0], id: 'duplicate' }),
    (p) => p.messages.push({ ...p.messages[1], id: 'q2' }, { ...p.messages[0], id: 'r2', replyTo: 'q2' }),
  ]) {
    const p = structuredClone(seed)
    mutate(p)
    const waits = rows(p)
    assert.equal(waits.length, 1, String(mutate))
    assert.deepEqual(
      waits[0].secondary,
      { label: 'Open thread', panel: { kind: 'thread', id: 'w' } },
      String(mutate),
    )
  }
})

test('a paused reply never replaces a more specific wait, decision or alert', () => {
  const p = pausedReply()
  const [ask] = p.tasks
  p.issues.push({ task: ask.id, id: 'approval', kind: 'permission', worker: 'w' })
  assert.deepEqual(rows(p), [])
  p.issues[0].closed = 'Allowed'
  ask.waitReason = 'Missing revision'
  assert.equal(rows(p)[0].secondary.label, 'Inspect checkout')
  delete ask.waitReason
  ask.deadline = now - 1
  const [alert] = rows(p)
  assert.equal(alert.label, 'Overdue')
  assert.equal(alert.secondary.label, 'Open thread')
  delete ask.deadline
  p.messages.push(message('followup', { kind: 'question', task: ask.id }))
  p.workers[1].queuePaused = true
  assert.equal(rows(p)[0].secondary.label, 'Open recipient')
})

test('Overview points to task queue review only for a current paused assignment', () => {
  const p = project([task('ready', 'queued', { resumeQueueVersion: 'a'.repeat(64) })])
  const owner = p.workers[0]
  owner.queuePaused = true
  owner.resumeQueue = { tasks: ['ready'], messages: [], deferred: [] }
  p.paused = true
  const [row] = rows(p)
  assert.equal(row.detail, 'Review and resume Nova’s queue from this task. The project queue is also paused.')
  assert.deepEqual(row.panel, { kind: 'task', id: 'ready' })
  assert.deepEqual(row.secondary.panel, { kind: 'thread', id: 'w' })
  for (const state of [{ demo: true }, { activityStale: true }, { storageHold: true }]) {
    assert.match(rows({ ...p, ...state })[0].detail, /^Open Nova to resume/)
  }
  for (const value of [undefined, 'stale']) {
    p.tasks[0].resumeQueueVersion = value
    assert.match(rows(p)[0].detail, /^Open Nova to resume/)
  }
})

test('same-title queue signals use the stored agent order, including tasks claimed by Inbox', () => {
  const title = 'Check release'
  const first = task('z', 'queued', { title, at: 50 })
  const second = task('a', 'queued', { title, at: 10 })
  const claimed = task('middle', 'queued')
  const peer = task('peer-task', 'queued', { worker: 'peer', title })
  const waiting = task('wait', 'waiting')
  const p = project([first, peer, task('done', 'completed', { title }), claimed, waiting, second])
  p.workers.forEach((w) => {
    w.queuePaused = true
  })
  p.issues.push({ id: 'open', task: claimed.id, worker: 'w', kind: 'permission' })
  const other = { ...project([task('z', 'queued', { title })]), id: 'other', paused: true }
  const before = structuredClone(p)
  const signals = workSignals([p, other], now)
  const local = signals.filter((s) => s.project === p)
  assert.equal(local.find((s) => s.panel.id === first.id).title, 'Queue position 1 of 3 · Check release')
  assert.equal(local.find((s) => s.panel.id === second.id).title, 'Queue position 3 of 3 · Check release')
  assert.equal(local.find((s) => s.panel.id === peer.id).title, title)
  assert.equal(local.find((s) => s.panel.id === waiting.id).title, waiting.title)
  assert.equal(signals.find((s) => s.project === other).title, title)
  assert.deepEqual(p, before)
  p.tasks = [claimed, second, first]
  const reordered = rows(p)
  assert.deepEqual(
    reordered.map((s) => [s.panel.id, s.title]),
    [
      ['a', 'Queue position 2 of 3 · Check release'],
      ['z', 'Queue position 3 of 3 · Check release'],
    ],
  )
  assert.equal(reordered[0].key, local.find((s) => s.panel.id === second.id).key)
  first.status = 'completed'
  assert.equal(rows(p)[0].title, title)
})

test('waiting twins have distinct task hints without queue positions or changed prerequisite links', () => {
  const title = 'Publish'
  const wait = (id) => task(id, 'waiting', { title, deps: ['blocker'] })
  const p = project([task('blocker', 'working'), wait('abcdefgh-one'), wait('abcdefgh-two')])
  const signals = rows(p)
  assert.equal(signals.length, 2)
  assert.equal(new Set(signals.map((s) => s.title)).size, 2)
  for (const signal of signals) {
    assert.match(signal.title, /^Waiting #.+ · Publish$/)
    assert.doesNotMatch(signal.title, /position/i)
    assert.equal(signal.label, 'Waiting on work')
    assert.deepEqual(signal.secondary.panel, { kind: 'task', id: 'blocker' })
  }
  p.tasks.pop()
  assert.equal(rows(p)[0].title, title)
  p.tasks.push(task('ready', 'queued', { title }))
  p.paused = true
  assert.deepEqual(
    rows(p)
      .map((s) => s.title)
      .sort(),
    ['Publish', 'Waiting · Publish'],
  )
})
