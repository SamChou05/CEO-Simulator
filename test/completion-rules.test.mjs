import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Team', '/fixture', 'main')
  project.paused = true
  project.workers = ['source', 'target', 'other'].map((key, skin) => ({
    id: key,
    name: skin ? 'Review' : 'Build',
    role: 'Developer',
    skin,
    chat: [],
  }))
  db.save(project)
  const restart = () => new Coordinator(db, new EventEmitter())
  const c = restart()
  const [p] = c.projects
  const [from, to] = p.workers
  const act = (type, data) => c.action({ type, key: id(), project: p.id, ...data })
  const rule = {
    from: from.id,
    to: to.id,
    endpoints: [from, to].map((w) => [w.id, w.name, w.role, 'default']),
    note: 'Verify the fix.',
    includeResult: false,
    defer: true,
    expectedRule: null,
  }
  const save = (patch) => act('completionRule', { ...rule, ...patch })
  function complete(extra = {}) {
    const task = {
      id: id(),
      worker: from.id,
      title: 'Fix tests',
      status: 'working',
      at: Date.now(),
      deps: [],
      ...extra,
    }
    p.tasks.unshift(task)
    c.complete(p, from, task, 'Private report')
    return task
  }
  return { db, c, p, restart, act, save, complete, from, to, rule }
}

test('only explicitly addressed completion rules survive persistence and stale edits', async (t) => {
  const { db, p, restart, act, save, rule, to } = fixture(t)
  const key = id()
  const first = await save({ key })
  assert.equal(await save({ key }), first)
  assert.equal(p.completionRules.length, 1)
  assert.deepEqual(p.messages, [])
  assert.deepEqual(restart().snapshot().projects[0].completionRules, p.completionRules)
  await assert.rejects(save({ key, note: 'Different instruction' }), /different action/)
  await assert.rejects(save({ expectedRule: null }), /connection changed/)
  await assert.rejects(save({ to: 'other' }), /agents changed/)
  await assert.rejects(save({ to: 'source' }), /two available/)
  await assert.rejects(save({ note: 'x'.repeat(501), expectedRule: first }), /500/)
  await assert.rejects(save({ defer: 1, expectedRule: first }), /delivery/)
  const second = await save({ expectedRule: first, includeResult: true })
  assert.notEqual(second, first)
  await assert.rejects(save({ expectedRule: first, remove: true }), /connection changed/)
  const count = db.load()[0].events.length
  const failure = t.mock.method(db, 'save', () => {
    throw Error('No disk')
  })
  await assert.rejects(save({ expectedRule: second, remove: true }), /No disk/)
  failure.mock.restore()
  assert.equal(db.load()[0].events.length, count)
  assert.equal(p.completionRules[0].id, second)
  await act('archive', { id: to.id })
  assert.deepEqual(p.completionRules, [])
  assert.deepEqual(db.load()[0].completionRules, [])
  await assert.rejects(save(rule), /two available/)
})

test('a queued rule sends one bounded, task-linked update without exposing reports by default', async (t) => {
  const { c, p, from, save, complete, db, restart } = fixture(t)
  const ruleId = await save()
  const job = complete()
  assert.equal(p.messages.length, 1)
  const [m] = p.messages
  assert.equal(m.completionRule, ruleId)
  assert.equal(m.defer, true)
  assert.equal(m.to, 'target')
  assert.equal(m.from, 'source')
  assert.equal(m.usageRoot, 'task:' + job.id)
  assert.equal(m.task, job.id)
  assert.match(m.text, /Fix tests.*Verify the fix/s)
  assert.doesNotMatch(m.text, /Private report/)
  assert.equal(m.state, 'sent')
  assert.ok(db.load()[0].events.find((e) => e.ref === m.id && e.kind === 'message'))
  c.complete(p, from, job, 'Duplicate observation')
  assert.equal(p.messages.length, 1)
  await save({ expectedRule: ruleId, remove: true })
  complete()
  assert.deepEqual(restart().projects[0].messages, [m])
})

test('acceptance and automatic delivery commit together and a revision emits nothing', async (t) => {
  const { db, p, act, save, complete, c, from } = fixture(t)
  await save({ includeResult: true, defer: false })
  const task = complete({ review: true })
  assert.equal(task.status, 'blocked')
  assert.deepEqual(p.messages, [])
  await act('resolve', { id: p.issues[0].id, answer: 'Clarify this', revise: true })
  assert.deepEqual(p.messages, [])
  c.complete(p, from, task, 'Revised result' + 'x'.repeat(3000))
  const accept = { id: p.issues[0].id, answer: 'Accept result', key: id() }
  const failure = t.mock.method(db, 'save', () => {
    throw Error('No disk')
  })
  await assert.rejects(act('resolve', accept), /No disk/)
  failure.mock.restore()
  assert.equal(task.status, 'blocked')
  assert.deepEqual(p.messages, [])
  await act('resolve', accept)
  await act('resolve', accept)
  assert.equal(task.status, 'completed')
  assert.equal(p.messages.length, 1)
  assert.equal(p.messages[0].defer, undefined)
  assert.match(p.messages[0].text, /Revised result/)
  assert.ok(p.messages[0].text.length < 2600)
  assert.deepEqual(db.load()[0].messages, p.messages)
})

test('a full deferred queue and ambiguous or unavailable recipients never derail completion', async (t) => {
  const { p, save, complete, to, c, db, restart } = fixture(t)
  const rule = await save()
  c.archiving.add(to)
  complete()
  c.archiving.delete(to)
  p.workers.push({ ...to, archived: true })
  const ambiguous = complete()
  assert.ok(p.events.some((e) => e.ref === ambiguous.id && e.text === 'Skipped automatic update'))
  assert.ok(!p.events.some((e) => e.ref === ambiguous.id && e.completionSkip))
  p.workers.pop()
  assert.deepEqual(p.messages, [])
  for (let n = 0; n < 8; n++) complete()
  const task = complete()
  assert.equal(task.status, 'completed')
  assert.equal(p.messages.length, 8)
  const skip = db.history(p).find((e) => e.ref === task.id && e.completionSkip)
  assert.deepEqual(skip.completionSkip, {
    rule,
    origin: rule,
    to: to.id,
    fromAccount: 'default',
    toAccount: 'default',
    reason: 'queue-full',
  })
  assert.doesNotMatch(JSON.stringify(skip), /Private report|Verify the fix/)
  assert.deepEqual(
    restart().projects[0].events.find((e) => e.id === skip.id),
    skip,
  )
})

test('skips track the exact rule revision and profiles without matching a recipient by name', async (t) => {
  const { p, to, save, complete, db } = fixture(t)
  const origin = await save()
  const rule = await save({ expectedRule: origin, includeResult: true, note: 'Secret instruction' })
  assert.equal(to.name, p.workers[2].name)
  to.accountId = 'replacement'
  const changed = complete()
  delete to.accountId
  to.threadAccountMismatch = true
  const unverified = complete()
  to.archived = true
  const unavailable = complete()
  const events = db.history(p).filter((e) => e.completionSkip)
  assert.equal(events.length, 3)
  for (const [task, reason] of [
    [changed, 'account-changed'],
    [unverified, 'accounts'],
    [unavailable, 'recipient'],
  ]) {
    const e = events.find((e) => e.ref === task.id)
    assert.deepEqual(e.completionSkip, {
      rule,
      origin,
      to: to.id,
      fromAccount: 'default',
      toAccount: 'default',
      reason,
    })
    assert.doesNotMatch(JSON.stringify(e), /Private report|Secret instruction|replacement/)
  }
  assert.equal(p.messages.length, 0)
})

test('pausing survives restart, preserves queued receipts and never catches up skipped completions', async (t) => {
  const { p, restart, save, complete } = fixture(t)
  const rule = await save()
  const first = complete()
  const held = await save({ expectedRule: rule, paused: true })
  const skipped = complete()
  assert.ok(restart().projects[0].completionRules[0].paused)
  await assert.rejects(save({ expectedRule: held }), /delivery/)
  await assert.rejects(save({ expectedRule: rule, paused: false }), /connection changed/)
  assert.equal(p.messages.length, 1)
  assert.equal(p.messages[0].task, first.id)
  const resumed = await save({ expectedRule: held, paused: false, note: 'Use new instructions' })
  const next = complete()
  assert.equal(p.messages.length, 2)
  assert.ok(p.messages.every((m) => m.task !== skipped.id && m.completionRule === rule))
  assert.ok(!p.events.some((e) => e.completionSkip))
  assert.ok(p.messages.find((m) => m.task === next.id).text.includes('Use new instructions'))
  await save({ expectedRule: resumed, remove: true })
  const fresh = await save()
  assert.notEqual(fresh, rule)
  const later = complete()
  assert.equal(p.messages.find((m) => m.task === later.id).completionRule, fresh)
})

test('title filters use literal folded text, survive restart and require explicit removal to broaden sharing', async (t) => {
  const { p, save, complete, restart } = fixture(t)
  for (const titleContains of [1, false, '', '    ', 'a'.repeat(101), 'a\nb', 'bad\u202e', '\ud800']) {
    await assert.rejects(save({ titleContains }), /title filter/)
  }
  const key = id()
  const expectedRule = await save({ key, titleContains: '  CAFÉ.* ', includeResult: true })
  await assert.rejects(save({ key, titleContains: 'other' }), /different action/)
  assert.equal(restart().projects[0].completionRules[0].titleContains, 'CAFÉ.*')
  await assert.rejects(save({ expectedRule }), /title filter/)
  complete({ title: 'café customers' })
  complete({ title: 'Public report', context: 'CAFÉ.*' })
  assert.equal(p.messages.length, 0)
  assert.ok(!p.events.some((e) => e.completionSkip))
  const yes = complete({ title: 'A cafe\u0301.* regression' })
  assert.equal(p.messages.length, 1)
  assert.equal(p.messages[0].task, yes.id)
  assert.match(p.messages[0].text, /Private report/)
  await save({ expectedRule, titleContains: null })
  assert.equal(Object.hasOwn(p.completionRules[0], 'titleContains'), false)
  const task = complete({ title: 'Other task' })
  assert.equal(p.messages.length, 2)
  assert.equal(p.messages[0].task, task.id)
  p.completionRules[0].titleContains = false
  complete()
  assert.equal(p.messages.length, 2)
})
