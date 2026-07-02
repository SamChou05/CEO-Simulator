import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  attentionScope,
  attentionState,
  quietThread,
  readQuiet,
  threadKey,
  visitTime,
} from '../src/attention/signals.mjs'
import { decisionGroups } from '../src/attention/decisions.mjs'

const now = Date.UTC(2026, 11, 12)
const hour = 3_600_000
const item = { at: now, id: 'i', worker: 'w' }
const task = { ...item, id: 't', status: 'working', title: 'Test session API', deps: [] }
function fixture(id = 'api') {
  return {
    id,
    workers: [{ id: 'w', chat: [{ ...item, role: 'agent', text: 'PRIVATE' }] }],
    tasks: [{ ...task }],
    issues: [],
    messages: [],
    events: [],
    notes: [],
  }
}
const save = (p, until = null) => quietThread(p, p.workers[0], until, now)
const state = (p, q, time = now) => attentionState([p], [q], time)

test('preferences survive serialization, separate identical worker ids, and omit content', () => {
  const p = fixture()
  const other = fixture('web')
  const snoozed = save(p, now + hour)
  const settled = save(other)
  const serialized = JSON.stringify([snoozed, settled])
  assert.ok(!serialized.includes('PRIVATE') && !serialized.includes('Test session API'))
  const saved = readQuiet(serialized)
  assert.deepEqual(saved, [snoozed, settled])
  assert.deepEqual(attentionState([p], saved, now).keep, saved)
  const before = attentionState([p, other], saved, now + hour - 1)
  assert.equal(before.quiet.size, 2)
  assert.equal(before.wakeAt, now + hour)
  const after = attentionState([p, other], saved, now + hour)
  assert.deepEqual(after.keep, [settled])
  assert.deepEqual(after.quiet.get(threadKey(other, 'w')), settled)
  assert.equal(after.wakeAt, Infinity)
  other.workers[0].archived = true
  assert.equal(state(other, settled).keep.length, 0)
})

test('invalid browser data falls back to visible threads and a fresh visit', () => {
  for (const bad of ['', 'bad', '{', '3', '{}', 'null', '[null,0,{},false]', '[{"project":"api","until":0}]'])
    assert.deepEqual(readQuiet(bad), [])
  for (const bad of ['NaN', '0', '-2', 'Infinity', '1.5', String(now + 1)])
    assert.equal(visitTime(bad, now), 0)
  assert.equal(visitTime(String(now - 1), now), now - 1)
})

test('only live repositories share the legacy visit timestamp, even if a demo was opened first', () => {
  const demo = { ...fixture('demo'), demo: true }
  const live = fixture('api')
  const web = fixture('web')
  const all = [demo, live, web]
  const state = attentionState(all, [], now)
  const key = (p) => attentionScope(all, p, state).visitKey
  const visits = new Map([['relay:attention:visit:v1', String(now - hour)]])
  assert.equal(visitTime(visits.get(key(demo)), now), 0)
  visits.set(key(demo), String(now))
  assert.equal(visitTime(visits.get(key(live)), now), now - hour)
  assert.equal(key(live), key(web))
  assert.equal(key(demo), attentionScope([demo], demo, state).visitKey)
  assert.deepEqual(attentionScope([demo], live, state).projects, [])
})

test('out-of-scope wake-ups are evaluated without discarding other quiet threads', () => {
  const demo = { ...fixture('demo'), demo: true }
  const live = fixture('api')
  const web = fixture('web')
  const all = [demo, live, web]
  const saved = all.map((p) => save(p))
  live.issues.push({ ...item, kind: 'permission', title: 'Allow checks?' })
  demo.tasks[0].status = 'failed'
  const state = attentionState(all, saved, now)
  const example = attentionScope(all, demo, state)
  const real = attentionScope(all, live, state)
  assert.equal(example.urgent.length, 1)
  assert.equal(real.urgent.length, 0)
  assert.equal(example.quiet.size, 0)
  assert.deepEqual([...real.quiet.values()], [saved[2]])
  assert.deepEqual(state.keep, [saved[2]])
  assert.equal(decisionGroups(real.projects)[0].project, live)
  assert.deepEqual(decisionGroups(example.projects), [])
})

test('quiet survives ordinary command activity, streaming deltas and outgoing chat', () => {
  const p = fixture()
  p.events.push({ ...item, kind: 'reply' })
  const q = save(p)
  p.workers[0].chat[0].text += ' delta'
  p.workers[0].chat.push({ ...item, id: 'local', role: 'user' })
  p.messages.push({ ...item, to: 'other', from: 'w' })
  p.tasks[0].status = 'waiting'
  p.events.push(
    { ...item, id: 'progress', kind: 'command' },
    { ...item, id: 'e', worker: 'other', kind: 'error' },
  )
  assert.deepEqual(state(p, q).keep, [q])
  p.events = []
  assert.deepEqual(state(p, q).keep, [q])
})

test('both settle and snooze wake on same-tick inbound messages, new work, replies, decisions and alerts', () => {
  const changes = {
    agent: (p) => p.workers[0].chat.push({ ...item, id: 'new', role: 'agent' }),
    peer: (p) => p.messages.push({ ...item, to: 'w', from: 'other', kind: 'handoff' }),
    reply: (p) => p.events.push({ ...item, kind: 'reply' }),
    decision: (p) => p.notes.push({ ...item, decision: true }),
    resolved: (p) => p.issues.push({ ...item, closed: 'Allow once' }),
    error: (p) => p.events.push({ ...item, kind: 'error' }),
    warning: (p) => p.events.push({ ...item, kind: 'warning' }),
    deadline: (p) => p.events.push({ ...item, kind: 'deadline' }),
    assignment: (p) => p.tasks.push({ ...task, id: 'another' }),
    done: (p) => (p.tasks[0].status = 'completed'),
    ack: (p) => Object.assign(p.messages[0], { state: 'acted', result: 'ok', actedAt: now }),
    blocked: (p) => (p.tasks[0].status = 'blocked'),
    failed: (p) => (p.tasks[0].status = 'failed'),
    interrupted: (p) => (p.tasks[0].status = 'interrupted'),
    wait: (p) => Object.assign(p.tasks[0], { status: 'waiting', waitReason: 'Missing commit' }),
    delivery: (p) => (p.messages[0].failed = true),
    urgent: (p) => (p.tasks[0].priority = 'urgent'),
  }
  for (const until of [null, now + hour])
    for (const [reason, change] of Object.entries(changes)) {
      const p = fixture()
      p.messages.push({ ...item, id: 'initial', to: 'w', state: 'received' })
      const q = save(p, until)
      assert.equal(state(p, q).quiet.size, 1)
      change(p)
      const after = state(p, q)
      assert.equal(after.quiet.size, 0, reason)
      assert.deepEqual(after.keep, [], reason)
    }
})

test('every open issue overrides a stored preference, even after reload with an old approval', () => {
  for (const kind of [
    'permission',
    'approval',
    'question',
    'input',
    'overlap',
    'review',
    'interrupted',
    'future-kind',
  ]) {
    const p = fixture()
    p.paused = true
    p.issues.push({ ...item, kind, title: 'Check scope', at: now - 1000, task: 't' })
    const [q] = readQuiet(JSON.stringify([save(p, now + hour)]))
    const after = state(p, q)
    assert.equal(after.required.has(threadKey(p, 'w')), true)
    assert.equal(after.quiet.size, 0)
    assert.equal(decisionGroups([p])[0].issues[0].id, item.id)
    p.issues[0].closed = 'Resolved'
    assert.equal(attentionState([p], after.keep, now).quiet.size, 0)
  }
})

test('a future deadline wakes the worker one hour ahead, then flips to overdue without a new snapshot', () => {
  for (const date of [
    { dueAt: now + hour + 100 },
    { deadlineAt: now + hour + 100 },
    { deadline: new Date(now + hour + 100).toISOString() },
  ]) {
    const p = fixture()
    Object.assign(p.tasks[0], date)
    const q = save(p, now + 2 * hour)
    const before = state(p, q)
    assert.equal(before.wakeAt, now + 100)
    assert.equal(before.quiet.size, 1)
    const due = state(p, q, now + 100)
    assert.equal(due.urgent[0].label, 'Due soon')
    assert.equal(due.quiet.size, 0)
    assert.equal(due.wakeAt, now + hour + 100)
    assert.equal(state(p, q, now + hour + 100).urgent[0].label, 'Overdue')
    p.tasks[0].status = 'cancelled'
    assert.equal(state(p, q).urgent.length, 0)
  }
})

test('urgent work is ordered, links to evidence and excludes duplicate, acted, dismissed or terminal rows', () => {
  const p = fixture()
  p.tasks = [
    { ...task, id: 'late', dueAt: now - 1 },
    { ...task, id: 'soon', dueAt: now + 1 },
    { ...task, id: 'done', dueAt: now - 1, status: 'completed' },
    { ...task, id: 'bad-date', deadline: 'tomorrow' },
    { ...task, id: 'held', status: 'waiting', waitReason: 'Missing revision' },
    { ...task, id: 'failure', status: 'failed' },
    { ...task, id: 'claimed', status: 'failed' },
  ]
  const m = { ...item, to: 'w', failed: true, text: 'Update' }
  p.messages = [
    { ...m, id: 'acted', state: 'acted' },
    { ...m, id: 'dismissed', dismissed: true },
    { ...m, id: 'check' },
    { ...m, id: 'already' },
  ]
  p.issues = [{ ...item, kind: 'delivery', task: 'claimed', message: 'already' }]
  const browser = fixture('web')
  browser.tasks[0].status = 'interrupted'
  browser.demo = true
  const order = () =>
    attentionState([browser, p], [], now).urgent.map((r) => [r.project.id, r.panel.kind, r.panel.id])
  const expected = [
    ['api', 'message', 'check'],
    ['api', 'task', 'failure'],
    ['api', 'task', 'late'],
    ['api', 'task', 'soon'],
    ['api', 'task', 'held'],
    ['web', 'task', 't'],
  ]
  assert.deepEqual(order(), expected)
  p.tasks.reverse()
  assert.deepEqual(order(), expected)
})

test('only the promoted head of the current worker queue stays urgent', () => {
  const p = fixture()
  p.tasks.push({ ...task, id: 'next', status: 'queued' }, { ...task, id: 'later', status: 'queued' })
  const q = save(p)
  const promotion = {
    ...item,
    kind: 'task',
    ref: 'next',
    text: 'Moved “Test session API” to the front of the queue',
  }
  p.events.push(promotion, { ...promotion, id: 'other', ref: 'later' })
  const after = state(p, q)
  assert.equal(after.quiet.size, 0)
  assert.deepEqual(
    after.urgent.map((u) => u.panel.id),
    ['next'],
  )
  p.events.unshift({ ...promotion, id: 'edit', text: 'Updated “Test session API”' })
  assert.equal(state(p, q).urgent.length, 0)
})
