import assert from 'node:assert/strict'
import test from 'node:test'
import { workSignals } from '../src/overview/waits.mjs'
import { assignments, decisionRows } from '../src/overview/summary.mjs'

const ready = { online: true, signedIn: true }
const primary = { id: 'default', name: 'Personal', provider: 'codex', ...ready }
const work = { ...primary, id: 'work', name: 'Studio' }
const snapshot = (...accounts) => ({ ...ready, accounts })
const task = { id: 'task', title: 'Check release', worker: 'mira', status: 'queued', at: 1, deps: [] }
const agent = { id: 'mira', name: 'Mira', accountId: 'work' }
const message = {
  id: 'delivery',
  to: agent.id,
  kind: 'message',
  text: 'Check the build',
  state: 'sent',
  at: 1,
}
const project = (extra = {}) => ({
  id: 'project',
  workers: [agent],
  tasks: [task],
  issues: [],
  messages: [],
  events: [],
  ...extra,
})
const read = (p, state = snapshot(primary)) => workSignals([p], 10, state)

test('one queue head per affected agent, scoped to its project and configured account', () => {
  const p = project({ tasks: [task, { ...task, id: 'next' }], workers: [agent, { ...agent, id: 'idle' }] })
  const other = project({ id: 'garden', workers: [{ ...agent, accountId: 'default' }] })
  const before = structuredClone(p)
  const result = workSignals([p, other], 10, snapshot(primary))
  assert.equal(result.length, 1)
  const [signal] = result
  assert.equal(signal.project, p)
  assert.equal(signal.label, 'Account unavailable')
  assert.match(signal.detail, /work/)
  assert.ok(!signal.routine)
  assert.deepEqual(signal.panel, { kind: 'task', id: task.id })
  assert.deepEqual(signal.secondary.panel, { kind: 'settings', tab: 'account' })
  assert.deepEqual(
    assignments(p, result).map((r) => r.panel.id),
    ['next'],
  )
  assert.equal(decisionRows([p]).decisions.length, 0)
  assert.deepEqual(read(p, snapshot(primary, work)), [])
  assert.deepEqual(p, before)
})

test('legacy hosts report Default only, stale or incomplete connections cannot assert a live failure', () => {
  const p = project()
  const legacy = project({ workers: [{ id: 'mira', name: 'Mira' }] })
  assert.deepEqual(workSignals([p], 10), [])
  for (const state of [ready, snapshot()]) {
    assert.deepEqual(read(legacy, state), [])
    assert.equal(read(p, state)[0].label, 'Account unavailable')
    assert.equal(read(legacy, { ...state, signedIn: false })[0].label, 'Check sign-in')
    assert.equal(read(legacy, { ...state, online: false })[0].label, 'Account offline')
  }
  assert.equal(read(legacy, snapshot(work))[0].label, 'Account unavailable')
  assert.equal(read(p, snapshot(work, work))[0].label, 'Account unavailable')
  const [signedOut] = read(p, snapshot(primary, { ...work, signedIn: false }))
  assert.equal(signedOut.label, 'Check sign-in')
  assert.match(signedOut.detail, /Studio.*work/)
  assert.equal(read(p, snapshot(primary, { ...work, online: false }))[0].label, 'Account offline')
  const [checking] = read(legacy, { online: true })
  assert.ok(checking.routine)
  assert.equal(checking.label, 'Checking account')
  const [stale] = read({ ...p, activityStale: true })
  assert.equal(stale.label, 'Last seen queued')
  assert.ok(stale.routine)
  assert.equal(stale.secondary, undefined)
})

test('existing decisions and actionable holds take precedence, deadlines retain one recovery route', () => {
  const issue = { id: 'ask', worker: 'mira', kind: 'permission', title: 'Review', at: 1 }
  for (const extra of [
    { demo: true },
    { storageHold: { id: 'stop' } },
    { workers: [{ ...agent, archived: true }] },
    { workers: [agent, agent] },
    { workers: [{ ...agent, run: { key: 'turn' } }] },
    { tasks: [task, { ...task, id: 'running', status: 'working' }] },
    { issues: [issue] },
    { issues: [{ ...issue, task: task.id }] },
    { issues: [{ ...issue, kind: 'effort' }] },
    { messages: [{ ...message, from: 'mira', to: 'peer', kind: 'question', state: 'received' }] },
  ])
    assert.deepEqual(read(project(extra)), [], JSON.stringify(extra))
  assert.equal(read(project({ issues: [{ ...issue, closed: 'Expired' }] }))[0].label, 'Account unavailable')
  assert.equal(read(project({ paused: true }))[0].label, 'Queue paused')
  assert.equal(read(project({ workers: [{ ...agent, queuePaused: true }] }))[0].label, 'Agent queue paused')
  assert.equal(
    read(project({ tasks: [{ ...task, waitReason: 'Missing commit' }] }))[0].label,
    'Checkout blocked',
  )
  const usage = { waits: [{ kind: 'capacity', worker: 'mira', task: 'task', reason: 'No slots' }] }
  assert.equal(read(project({ usage }))[0].label, 'Waiting for capacity')
  const alerts = read(project({ tasks: [{ ...task, deadline: 5 }] }))
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].label, 'Overdue')
  assert.match(alerts[0].detail, /Account unavailable/)
})

test('a queued delivery precedes ordinary tasks but held or deferred notes never wake idle agents', () => {
  const p = project({ messages: [message] })
  assert.deepEqual(
    read(p).map((r) => r.panel),
    [{ kind: 'message', id: 'delivery' }],
  )
  const resumed = { ...task, id: 'resumed' }
  assert.deepEqual(
    read(project({ tasks: [task, resumed], messages: [{ ...message, resume: 'resumed' }] })).map(
      (r) => r.panel,
    ),
    [{ kind: 'task', id: 'resumed' }],
  )
  for (const change of [
    { defer: true },
    { state: 'received' },
    { dismissed: true },
    { attempt: 'ongoing' },
    { resume: 'unknown' },
  ])
    assert.deepEqual(read(project({ tasks: [], messages: [{ ...message, ...change }] })), [])
  const q = { ...message, kind: 'question', task: 'sender-task', from: 'sender' }
  const stop = { worker: 'sender', kind: 'interrupted', stop: { questions: [q.id] } }
  assert.deepEqual(read(project({ tasks: [], messages: [q], issues: [stop] })), [])
  const approval = { worker: 'mira', kind: 'permission', deliveries: [q.id] }
  assert.deepEqual(read(project({ messages: [q], issues: [approval] })), [])
})

const mismatch = { ...agent, codex: 'private-thread', threadAccountMismatch: true }

test('an unverified thread takes precedence over connection health only for its affected queue', () => {
  const p = project({ workers: [mismatch], tasks: [task, { ...task, id: 'next' }] })
  const other = project({ id: 'other', workers: [{ ...agent, codex: mismatch.codex }] })
  const healthy = snapshot(primary, work)
  const signals = workSignals([other, p], 10, healthy)
  assert.equal(signals.length, 1)
  const [wait] = signals
  assert.equal(wait.project, p)
  assert.equal(wait.label, 'Thread account mismatch')
  assert.match(wait.detail, /verify this thread.*Studio.*work/)
  assert.doesNotMatch(wait.detail, /private-thread|reconnect/i)
  assert.ok(!wait.routine)
  assert.deepEqual(wait.panel, { kind: 'task', id: task.id })
  assert.deepEqual(wait.secondary.panel, { kind: 'thread', id: agent.id })
  assert.deepEqual(
    assignments(p, signals).map((row) => row.panel.id),
    ['next'],
  )
  for (const state of [
    snapshot(primary, { ...work, online: false }),
    snapshot(primary, { ...work, signedIn: false }),
    snapshot(primary),
    { online: false },
  ]) {
    const [row] = read(p, state)
    assert.equal(row.label, wait.label)
    assert.doesNotMatch(row.detail, /reconnect/i)
    assert.deepEqual(row.secondary, wait.secondary)
  }
  // No parsing the provider's native ID or inferring a match from a profile name.
  assert.deepEqual(read(other, healthy), [])
  assert.equal(
    read(project({ workers: [{ ...mismatch, accountId: undefined }] }), ready)[0].label,
    wait.label,
  )
})

test('thread mismatch follows delivery and resume priority without duplicating other blockers', () => {
  const signals = (extra) => read(project({ workers: [mismatch], ...extra }), snapshot(primary, work))
  const oldest = { ...message, id: 'oldest' }
  const deliveries = signals({ messages: [message, oldest] })
  assert.equal(deliveries.length, 1)
  assert.equal(deliveries[0].label, 'Thread account mismatch')
  assert.deepEqual(deliveries[0].panel, { kind: 'message', id: oldest.id })
  const resumed = { ...task, id: 'resumed' }
  assert.deepEqual(
    signals({ tasks: [task, resumed], messages: [{ ...message, resume: resumed.id }] }).map((r) => r.panel),
    [{ kind: 'task', id: resumed.id }],
  )
  for (const extra of [
    { tasks: [] },
    { tasks: [], messages: [{ ...message, defer: true }] },
    { workers: [{ ...mismatch, run: { key: 'active' } }] },
    { issues: [{ id: 'decision', kind: 'permission', worker: agent.id, task: task.id }] },
  ])
    assert.deepEqual(signals(extra), [])
  const labels = (extra) => signals(extra).map((r) => r.label)
  assert.deepEqual(labels({ paused: true }), ['Queue paused'])
  assert.deepEqual(labels({ workers: [{ ...mismatch, queuePaused: true }] }), ['Agent queue paused'])
  const [stale] = signals({ activityStale: true })
  assert.equal(stale.label, 'Last seen queued')
  assert.ok(stale.routine)
  assert.equal(stale.secondary, undefined)
  assert.doesNotMatch(stale.detail, /mismatch|reconnect/i)
  const overdue = signals({ tasks: [{ ...task, deadline: 5 }] })
  assert.equal(overdue.length, 1)
  assert.equal(overdue[0].label, 'Overdue')
  assert.match(overdue[0].detail, /Thread account mismatch/)
})

function comparable() {
  const owner = { ...agent, missionVersion: 'owner-v1' }
  const peer = { ...owner, id: 'peer', accountId: 'default', missionVersion: 'peer-v1' }
  const head = { ...task, assignmentVersion: 'head-v1' }
  const p = project({
    workers: [owner, peer],
    tasks: [head, { ...head, id: 'next', assignmentVersion: 'next-v1' }],
    accountRecommendations: { revision: 3, order: [{ id: primary.id, name: primary.name }] },
  })
  return { p, head, owner, peer }
}

test('account waits offer an unselected comparison for the exact head alongside Task and Connection settings', () => {
  const { p, head, owner } = comparable()
  p.messages.push({ ...message, defer: true })
  const before = structuredClone(p)
  for (const state of [
    snapshot(primary, { ...work, online: false }),
    snapshot(primary, { ...work, signedIn: false }),
    snapshot(primary),
  ]) {
    const signals = read(p, state)
    assert.equal(signals.length, 1)
    const [row] = signals
    const panel = { kind: 'task', id: head.id }
    assert.deepEqual(row.panel, panel)
    assert.deepEqual(row.secondary.panel, { kind: 'settings', tab: 'account' })
    assert.deepEqual(row.compare, {
      ...panel,
      compareMove: {
        project: p.id,
        worker: owner.id,
        owner: owner.missionVersion,
        assignment: head.assignmentVersion,
        revision: 3,
      },
    })
  }
  assert.deepEqual(p, before)
})

test('comparison is unavailable for stale, ambiguous, ineligible or already bound work', () => {
  for (const change of [
    ({ p }) => (p.activityStale = true),
    ({ p }) => (p.accountRecommendations.order = []),
    ({ owner }) => delete owner.missionVersion,
    ({ head }) => delete head.assignmentVersion,
    ({ peer }) => (peer.archived = true),
    ({ peer }) => delete peer.missionVersion,
    ({ peer }) => (peer.accountId = 'unapproved'),
    ({ peer }) => (peer.threadAccountMismatch = true),
    ({ peer }) => (peer.lead = true),
    ({ p }) => p.accountRecommendations.order.push({ ...p.accountRecommendations.order[0] }),
    ({ owner }) => (owner.threadAccountMismatch = true),
    ({ head }) => (head.planOnly = true),
    ({ head }) => (head.moveCommit = {}),
    ({ head }) => (head.handoff = {}),
    ({ head }) => (head.evidence = { kind: 'check' }),
    ({ p, head }) => p.tasks.push({ ...head }),
  ]) {
    const f = comparable()
    change(f)
    const [row] = read(f.p)
    assert.deepEqual(row.panel, { kind: 'task', id: f.head.id }, String(change))
    assert.equal(row.compare, undefined, String(change))
  }
  const { p, owner, peer } = comparable()
  assert.deepEqual(read({ ...p, demo: true }), [])
  assert.deepEqual(read({ ...p, workers: [...p.workers, { ...owner }] }), [])
  assert.deepEqual(read({ ...p, workers: [{ ...owner, run: { key: 'active' } }, peer] }), [])
  const [checking] = read(p, snapshot(primary, { ...work, signedIn: undefined }))
  assert.equal(checking.compare, undefined)
})

test('a delivery or reply-bound assignment keeps its receipt route even when it targets the queue head', () => {
  const { p, head } = comparable()
  for (const [delivery, panel] of [
    [message, { kind: 'message', id: message.id }],
    [
      { ...message, resume: head.id },
      { kind: 'task', id: head.id },
    ],
    [
      { ...message, resume: 'next' },
      { kind: 'task', id: 'next' },
    ],
  ]) {
    const [row] = read({ ...p, messages: [delivery] })
    assert.deepEqual(row.panel, panel)
    assert.deepEqual(row.secondary.panel, { kind: 'settings', tab: 'account' })
    assert.equal(row.compare, undefined)
  }
})

function returning() {
  const { p, head, owner, peer } = comparable()
  const question = {
    id: 'ask',
    kind: 'question',
    from: owner.id,
    to: peer.id,
    task: head.id,
    at: 2,
    state: 'acted',
    text: 'Private question',
    result: 'Private reply',
  }
  // The responder's task is independent of the one waiting for this answer.
  const reply = {
    ...message,
    from: peer.id,
    replyTo: question.id,
    resume: head.id,
    task: 'other',
    text: question.result,
    at: 3,
  }
  p.tasks.push({ ...head, id: 'other', worker: peer.id, status: 'completed' })
  p.messages.push(reply, question)
  return { p, head, owner, peer, question, reply }
}

test('one return delivery adds a receipt to the exact task without losing the account diagnosis', () => {
  for (const [label, state] of [
    ['Account offline', snapshot(primary, { ...work, online: false })],
    ['Check sign-in', snapshot(primary, { ...work, signedIn: false })],
    ['Account unavailable', snapshot(primary)],
    ['Thread account mismatch', snapshot(primary, work)],
  ]) {
    const { p, head, owner, reply, question } = returning()
    const mismatch = label === 'Thread account mismatch'
    if (mismatch) owner.threadAccountMismatch = true
    const before = structuredClone(p)
    const rows = read(p, state)
    assert.equal(rows.length, 1)
    const [row] = rows
    assert.equal(row.label, label)
    assert.deepEqual(row.panel, { kind: 'task', id: head.id })
    assert.deepEqual(
      row.secondary.panel,
      mismatch ? { kind: 'thread', id: owner.id } : { kind: 'settings', tab: 'account' },
    )
    assert.deepEqual(row.reply, { id: reply.id, question: question.id, sender: 'Mira (peer)', byUser: false })
    assert.equal(row.compare, undefined)
    assert.doesNotMatch(row.detail, /Private/)
    assert.deepEqual(p, before)
    head.deadline = 5
    const [late] = read(p, state)
    assert.equal(late.label, 'Overdue')
    assert.ok(late.detail.includes(label))
    assert.deepEqual(late.reply, row.reply)
  }
})

test('return receipts use project-local identities and developer attribution even with shared IDs', () => {
  const first = returning(),
    second = returning()
  second.p.id = 'second'
  second.peer.name = 'Sky'
  second.question.actedByUser = true
  second.reply.kind = 'handoff'
  second.reply.id = second.head.id
  const state = snapshot(primary)
  const rows = workSignals([first.p, second.p], 10, state)
  assert.equal(rows.length, 2)
  const link = rows.find((r) => r.project === second.p).reply
  assert.deepEqual(link, { id: second.head.id, question: second.question.id, sender: 'Sky', byUser: true })
  assert.equal(rows.find((r) => r.project === first.p).reply.byUser, false)
  delete second.question.actedByUser
  second.reply.createdByUser = true
  assert.deepEqual(read(second.p)[0].reply, link)
})

test('a different queue head never borrows a reply link, even if its message ID aliases the task', () => {
  const { p, head, reply } = returning()
  const earlier = { ...message, id: head.id }
  p.messages.push(earlier)
  const [first] = read(p)
  assert.deepEqual(first.panel, { kind: 'message', id: earlier.id })
  assert.equal(first.reply, undefined)
  p.messages.pop()
  p.messages.unshift(earlier)
  assert.equal(read(p)[0].reply.id, reply.id)
  p.messages = []
  assert.equal(read(p)[0].reply, undefined)
})

test('ambiguous or previously handled replies, claims and stale connections cannot advertise a return link', () => {
  for (const mutate of [
    ({ p }) => p.messages.push(p.messages[0]),
    ({ p }) => p.messages.push({ ...p.messages[1] }),
    ({ p, head }) => p.tasks.push({ ...head }),
    ({ p, peer }) => p.workers.push({ ...peer }),
    ({ p, reply }) => p.messages.push({ ...reply, id: 'alias', resume: undefined }),
    ({ p, reply, question }) =>
      p.messages.push({ ...reply, id: 'r2', replyTo: 'q2' }, { ...question, id: 'q2' }),
    ({ p }) => (p.activityStale = true),
    ({ p }) => (p.paused = true),
    ({ p }) => (p.storageHold = { id: 'hold' }),
    ({ owner }) => (owner.queuePaused = true),
    ({ owner }) => (owner.run = { key: 'working' }),
    ({ head }) => (head.worker = 'peer'),
    ({ head }) => (head.status = 'waiting'),
    ({ head }) => (head.waitReason = 'Checkout blocked'),
    ({ reply }) => (reply.attempt = 'prior'),
    ({ reply }) => (reply.receivedAt = 2),
    ({ reply }) => (reply.actedAt = 3),
    ({ reply }) => (reply.withdrawnAt = 2),
    ({ reply }) => (reply.failed = true),
    ({ reply }) => (reply.deliveryHold = 'ambiguous'),
    ({ reply }) => (reply.defer = true),
    ({ reply }) => (reply.dismissed = true),
    ({ reply }) => (reply.replyTo = 'missing'),
    ({ reply }) => (reply.id = 'invalid id'),
    ({ reply }) => (reply.from = 'wrong'),
    ({ reply }) => (reply.resume = 'next'),
    ({ reply }) => (reply.state = 'received'),
    ({ question }) => (question.state = 'received'),
    ({ question }) => (question.result = 'different'),
    ({ peer }) => (peer.name = ' '),
    ({ p, question }) => p.issues.push({ message: question.id }),
    ({ p, reply }) => p.issues.push({ deliveries: [reply.id] }),
    ({ p, owner }) => (p.usage = { waits: [{ worker: owner.id, kind: 'capacity', task: task.id }] }),
  ]) {
    const f = returning()
    mutate(f)
    assert.ok(!read(f.p).some((r) => r.reply), String(mutate))
  }
  const { p } = returning()
  for (const state of [snapshot(primary, work, work), snapshot(primary, { ...work, signedIn: undefined })])
    assert.ok(!read(p, state).some((r) => r.reply))
})

test('a local project alias preserves the reply but stale or ambiguous project data does not', () => {
  const { p, reply } = returning()
  const state = { ...snapshot(primary), projects: [p] }
  const alias = { ...p, name: 'Short local label' }
  assert.equal(read(alias, state)[0].reply.id, reply.id)
  assert.equal(read(structuredClone(alias), state)[0].reply, undefined)
  state.projects.push({ ...p })
  assert.equal(read(alias, state)[0].reply, undefined)
})

test('a shared checkout check does not hide the text queue’s own sign-in or session wait', () => {
  const text = { ...work, provider: 'claude' }
  const worker = { ...agent, provider: 'claude' }
  const run = { id: 'run', worker: 'gate', cwd: '/repo', status: 'running', name: 'lint' }
  const p = project({
    cwd: run.cwd,
    workers: [worker, { id: 'gate' }, { id: 'shared' }, { id: 'isolated', cwd: '/branch' }],
    tasks: [
      task,
      { ...task, worker: 'gate', id: 'lint', status: 'waiting', requireCheck: true, checkRuns: [run] },
      { ...task, worker: 'shared', id: 'build', at: 2 },
      { ...task, worker: 'isolated', id: 'docs' },
    ],
  })
  const connected = snapshot(primary, text)
  const checks = read(p, connected)
  assert.deepEqual(
    checks.map((row) => [row.panel.id, row.label]),
    [
      ['lint', 'Check running'],
      ['build', 'Waiting for check'],
    ],
  )
  function waiting(profile) {
    const rows = read(p, snapshot(primary, profile)).filter((row) => row.worker === worker.id)
    assert.equal(rows.length, 1)
    assert.deepEqual(rows[0].panel, { kind: 'task', id: task.id })
    return rows[0]
  }
  const signedOut = waiting({ ...text, signedIn: false })
  assert.equal(signedOut.label, 'Check sign-in')
  assert.deepEqual(signedOut.secondary.panel, { kind: 'settings', tab: 'account' })
  worker.textAssignmentHold = 'unverified'
  const session = waiting(text)
  assert.equal(session.label, 'Check text session')
  assert.deepEqual(session.secondary.panel, { kind: 'thread', id: worker.id })
  delete worker.textAssignmentHold
  const changed = read(p, snapshot({ ...primary, accountChanged: true }, text))
  assert.deepEqual(
    changed.filter((row) => !row.routine).map((row) => [row.panel.id, row.label]),
    [['docs', 'Sign-in changed']],
  )
  assert.deepEqual(read(p, connected), checks)
})

test('a recycled profile cannot lend a queued worker its name or availability', () => {
  const changed = snapshot(primary, { ...work, provider: 'claude', name: 'Replacement' })
  for (const worker of [agent, mismatch]) {
    const [wait] = read(project({ workers: [worker], tasks: [task] }), changed)
    assert.equal(wait.label, 'Thread account mismatch')
    assert.doesNotMatch(wait.detail, /Replacement/)
    assert.deepEqual(wait.secondary.panel, { kind: 'thread', id: worker.id })
  }
  const worker = { ...agent, provider: 'claude', textAssignmentHold: 'new-worker' }
  const [wait] = read(project({ workers: [worker], tasks: [task] }), changed)
  assert.equal(wait.label, 'New agent required')
  assert.deepEqual(wait.secondary.panel, { kind: 'thread', id: worker.id })
  assert.deepEqual(read(project({ workers: [worker], tasks: [] }), changed), [])
})
