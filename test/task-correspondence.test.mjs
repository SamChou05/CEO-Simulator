import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/details/correspondence.ts', import.meta.url))],
  format: 'esm',
  bundle: true,
  write: false,
})
const { correspondence, isOpen } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

const workers = ['Lead', 'Web', 'API'].map((name) => ({ id: name, name, codex: name, chat: [] }))
const question = {
  id: 'q',
  task: 'child',
  senderAttempt: 'first',
  kind: 'question',
  at: 1,
  from: 'Web',
  to: 'API',
  state: 'acted',
  text: 'Version?',
  result: 'Use v2',
}
const answer = {
  id: 'r',
  task: 'other',
  attempt: 'next',
  kind: 'handoff',
  at: 2,
  from: 'API',
  to: 'Web',
  state: 'received',
  text: 'Use v2',
  replyTo: 'q',
  resume: 'child',
}

function fixture(...messages) {
  const child = {
    id: 'child',
    parent: 'root',
    worker: 'Lead',
    attempts: [
      { id: 'first', worker: 'Web' },
      { id: 'next', worker: 'Web' },
    ],
  }
  const tasks = [{ id: 'root', worker: 'Lead' }, child, { id: 'other', worker: 'API' }]
  return { id: 'project', workers, messages, tasks, issues: [] }
}
const rows = (p, at = 1) => correspondence(p, p.tasks[at])
const ids = (p, at) => rows(p, at).map((group) => group.map((row) => row.message.id))

test('a real failed reply and retry retain the asking run while the receipt advances', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const seed = makeProject('Test', '/fixture', 'main')
  seed.workers = workers
  store.save(seed)
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  let starts = 0
  client.rpc = async (method) => {
    if (method === 'turn/start' && ++starts === 3) throw new Error('Receipt lost')
    return { turn: { id: id() } }
  }
  const c = new Coordinator(store, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects
  const [, web, api] = p.workers
  const view = () => rows(c.snapshot().projects[0], 0)
  const task = await c.action({
    type: 'task',
    key: id(),
    project: p.id,
    worker: web.id,
    title: 'Connect client',
  })
  await flush()
  c.agent(p, web, 'relay_send', { kind: 'question', to: api.id, text: question.text })
  await flush()
  await c.finish(p, web, { id: web.run.turn, status: 'completed' })
  api.run.output = answer.text
  await c.finish(p, api, { id: api.run.turn, status: 'completed' })
  await flush()
  const failed = view()
  assert.equal(failed.length, 1)
  assert.deepEqual(
    failed[0].map((r) => r.receipt),
    ['Answered', 'Failed'],
  )
  assert.ok(isOpen(failed[0]))
  await c.action({ type: 'resume', key: id(), project: p.id, id: task })
  await flush()
  const [retry] = view()
  assert.deepEqual(
    retry.map((r) => r.source),
    ['Asked on run 1', 'To run 3'],
  )
  assert.equal(retry[1].receipt, 'Received')
  c.agent(p, web, 'relay_ack', { id: retry[1].message.id, result: 'Updated' })
  assert.ok(!isOpen(view()[0]))
  assert.equal(starts, 4)
})

test('a delegated question and handoff reply belong once on each linked task, never the budget root', () => {
  const p = fixture({ ...answer, usageRoot: 'task:root' }, { ...question, usageRoot: 'task:root' })
  assert.deepEqual(ids(p, 0), [])
  assert.deepEqual(ids(p), [['q', 'r']])
  assert.deepEqual(ids(p, 2), [['q', 'r']])
  assert.deepEqual(
    rows(p)[0].map((r) => r.from),
    ['Web', 'API'],
  )
  assert.deepEqual(
    rows(p, 2)[0].map((r) => r.source),
    ['Answered here', 'From this task'],
  )
  assert.deepEqual(
    rows(p)[0].map((r) => r.source),
    ['Asked on run 1', 'To run 2'],
  )
})

test('same text, duplicate IDs and conflicting links cannot introduce another conversation', () => {
  for (const others of [
    [{ ...answer, replyTo: undefined }],
    [answer, { ...answer, id: 'another' }],
    [answer, { ...answer }],
    [{ ...answer, to: 'Lead' }],
    [{ ...answer, resume: 'root' }],
    [{ ...answer, text: 'Different' }],
  ])
    assert.deepEqual(ids(fixture(question, ...others)), [['q']])
  assert.deepEqual(ids(fixture(question, { ...question }, answer)), [])
  const p = fixture(question, answer)
  p.tasks.push({ ...p.tasks[1] })
  assert.deepEqual(ids(p), [])
})

test('receipt requires exact attempt ownership and deferred membership, never an active teammate or reused ID', () => {
  const incoming = {
    id: 'note',
    from: 'API',
    to: 'Web',
    kind: 'message',
    state: 'received',
    text: 'Note',
    attempt: 'next',
  }
  const p = fixture(incoming)
  assert.deepEqual(ids(p), [['note']])
  assert.deepEqual(ids(fixture({ ...incoming, to: 'Lead' })), [])
  assert.deepEqual(ids(fixture({ ...incoming, attempt: undefined })), [])
  Object.assign(incoming, { defer: true, at: 10, receivedAt: 30 })
  const run = p.tasks[1].attempts[1]
  Object.assign(run, { turn: 'native', startedAt: 20, endedAt: 40 })
  assert.deepEqual(ids(p), [])
  run.deferred = ['note']
  assert.deepEqual(ids(p), [['note']])
  p.tasks[0].attempts = [{ id: 'next', worker: 'Web' }]
  assert.deepEqual(ids(p), [])
  p.tasks[0].attempts = []
  p.messages.push({ id: 'other', attempts: [{ id: 'next', worker: 'Web' }] })
  assert.deepEqual(ids(p), [])
})

test('a deferred receipt requires its original account without hiding the sender’s task', () => {
  const note = {
    id: 'note',
    task: 'other',
    from: 'API',
    to: 'Web',
    kind: 'handoff',
    text: 'Private finding',
    defer: true,
    at: 10,
    state: 'received',
    receivedAt: 30,
    attempt: 'next',
  }
  const p = fixture(note)
  p.workers = workers.map((w) => (w.id === 'Web' ? { ...w, accountId: 'work' } : w))
  const run = p.tasks[1].attempts[1]
  Object.assign(run, {
    turn: 'native',
    startedAt: 20,
    endedAt: 40,
    deferred: [note.id],
    accountId: 'personal',
  })
  // A native turn ID can recur across accounts, but cannot repair a mismatch.
  p.tasks[0].attempts = [{ id: 'another', worker: 'Lead', turn: 'native' }]
  assert.deepEqual(ids(p), [])
  assert.equal(rows(p, 2)[0][0].source, 'From this task')
  run.accountId = 'work'
  assert.equal(rows(p)[0][0].source, 'To run 2')
  p.workers.push({ ...p.workers[1], accountId: 'personal' })
  assert.deepEqual(ids(p), [])
  assert.equal(rows(p, 2)[0][0].to, 'Agent unavailable')
})

test('a lost deferred start and actual retry show only the current reservation and receipt', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const seed = makeProject('Retry', '/fixture', 'main')
  seed.workers = workers
  store.save(seed)
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  const retry = Promise.withResolvers()
  let starts = 0
  client.rpc = async (method) => {
    if (method !== 'turn/start') return {}
    if (++starts === 1) throw new Error('Start confirmation lost')
    return retry.promise
  }
  const c = new Coordinator(store, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects
  const act = async (type, data) => {
    const result = await c.action({ type, project: p.id, key: id(), ...data })
    await flush()
    return result
  }
  const view = () =>
    rows(c.snapshot().projects[0], 0)
      .flat()
      .map(({ source, receipt }) => [source, receipt])
  const note = await act('message', { to: 'Web', kind: 'message', text: 'Use v2', defer: true })
  const task = await act('task', { worker: 'Web', title: 'Connect client' })
  const issue = p.issues.find((i) => i.message === note && i.kind === 'delivery')
  assert.deepEqual(view(), [['To run 1 · Delivery unconfirmed', 'Failed']])
  await act('resume', { id: task })
  await act('resolve', { id: issue.id, answer: 'Resume' })
  assert.deepEqual(
    p.tasks[0].attempts.map((a) => a.deferred),
    [[note], [note]],
  )
  assert.deepEqual(view(), [['To run 2 · Delivery unconfirmed', 'Sent']])
  retry.resolve({ turn: { id: id() } })
  await flush()
  assert.deepEqual(view(), [['To run 2', 'Received']])
  c.agent(p, p.workers[1], 'relay_ack', { id: note, result: 'Updated' })
  assert.deepEqual(view(), [['To run 2', 'Acted on']])
  assert.equal(starts, 2)
})

test('legacy, reassigned and ambiguous records do not borrow identity from another run or agent', () => {
  const p = fixture({ ...question, senderAttempt: undefined, attempt: 'first' })
  assert.equal(rows(p)[0][0].source, 'Run not recorded')
  p.messages[0].senderAttempt = 'first'
  p.tasks[1].attempts[0].worker = 'Lead'
  p.workers = [...workers, { ...workers[1], name: 'Reused' }]
  const [[row]] = rows(p)
  assert.equal(row.source, 'Run unverified')
  assert.equal(row.from, 'Agent unavailable')
  const invalidRun = fixture(question, { ...answer, attempt: 'missing' })
  assert.equal(rows(invalidRun)[0][1].source, 'Run unverified')
  assert.deepEqual(ids(fixture()), [])
})

test('open delivery order and counts use the reply, dismissal and withdrawal independently', () => {
  const base = { from: 'Web', to: 'API', task: 'child', kind: 'message', state: 'sent', text: 'Check', at: 5 }
  const p = fixture(
    { ...base, id: 'withdrawn', dismissed: true, withdrawnAt: 9 },
    { ...base, id: 'dismissed', dismissed: true, failed: true },
    { ...base, id: 'failed', failed: true, at: 3 },
    { ...base, id: 'next', defer: true, at: 4 },
    { ...answer, attempt: undefined, state: 'sent' },
    question,
  )
  p.workers = workers.map((w) => ({ ...w, queuePaused: w.id === 'Web' }))
  assert.equal(rows(p)[2][1].receipt, 'Sent')
  Object.assign(p.tasks[1], { worker: 'Web', status: 'queued' })
  const groups = rows(p)
  assert.deepEqual(
    groups.map((g) => g.at(-1).receipt),
    ['Next assignment', 'Failed', 'Sent · Queue paused', 'Withdrawn', 'Dismissed'],
  )
  assert.deepEqual(groups.map(isOpen), [true, true, true, false, false])
  assert.equal(groups[2][0].receipt, 'Answered')
  p.messages[4].dismissed = true
  assert.equal(rows(p).filter(isOpen).length, 2)
})

test('mislinked messages keep only their own task record, without claiming a verified answer', () => {
  const p = fixture(question, { ...answer, text: 'Other content' })
  assert.deepEqual(ids(p), [['q']])
  assert.equal(rows(p)[0][0].source, 'Reply unverified')
  assert.deepEqual(ids(p, 2), [['r']])
  assert.equal(rows(p, 2)[0][0].source, 'Question unverified')
  assert.deepEqual(correspondence(p, fixture(question).tasks[1]), [])
})

test('an operator acting for an archived worker is distinct from a teammate with a reused name', () => {
  const p = fixture({ ...question, createdByUser: true })
  p.workers = workers.map((w) => ({ ...w, name: 'Sam', archived: w.id === 'Web' }))
  const [[row]] = rows(p)
  assert.equal(row.from, 'You for Sam (Web) (archived)')
  assert.equal(row.to, 'Sam (API)')
})
