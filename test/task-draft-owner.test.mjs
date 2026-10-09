import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as drain } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { actionReceipt } from '../server/request-digest.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'relay-owner-'))
  const file = join(root, 'workspace.sqlite')
  const seed = makeProject('Drafts', root, 'main')
  seed.workers = ['Ada', 'Bao'].map((name, i) => ({
    id: 'w' + i,
    name,
    role: 'Developer',
    lead: !i,
    codex: 'thread' + i,
    chat: [],
  }))
  seed.notes.push({ id: 'decision', decision: true, text: 'Use UTC', revision: 2, at: 1 })
  let db
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const starts = []
  function open() {
    db?.close()
    db = new Store(file)
    if (!db.load().length) db.save(seed)
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      accountDefault: 'model-a',
      async rpc(method, params) {
        if (method === 'turn/start') starts.push(params)
        return { turn: { id: id() } }
      },
    })
    const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    const [p] = c.projects
    const draft = (worker = 'w0') => ({
      type: 'task',
      project: p.id,
      key: id(),
      title: 'Check timestamps',
      worker,
      expectedTaskOwner: c.snapshot().projects[0].workers.find((w) => w.id === worker).missionVersion,
    })
    return { c, p, client, db, draft, starts, restart: open }
  }
  return open()
}

const changed = /task recipient changed/i

test('guarded creation uses the exact current owner, catalog and lead scope before writing or dispatching', async (t) => {
  const { c, p, db, client, draft, starts } = fixture(t)
  const [lead, peer] = p.workers
  const request = draft()
  assert.match(request.expectedTaskOwner, /^[a-f0-9]{64}$/)
  const before = db.load()
  for (const change of [
    { worker: lead.name },
    { worker: peer.id },
    { expectedTaskOwner: null },
    { expectedTaskOwner: [request.expectedTaskOwner] },
  ])
    await assert.rejects(c.action({ ...request, ...change }), changed)
  for (const [obj, key, value] of [
    [lead, 'id', 'other'],
    [lead, 'accountId', 'studio'],
    [p, 'branch', 'next'],
    [lead, 'cwd', '/different'],
    [lead, 'role', 'Reviewer'],
    [lead, 'instructions', 'Audit'],
    [lead, 'lead', false],
    [peer, 'receiveDelegation', false],
    [client, 'accountDefault', 'model-b'],
    [p, 'workers', [lead, peer, { ...lead, archived: true }]],
  ]) {
    const previous = obj[key]
    obj[key] = value
    await assert.rejects(c.action(request), /task recipient changed|active thread/i, key)
    if (previous === undefined) delete obj[key]
    else obj[key] = previous
  }
  assert.deepEqual(db.load(), before)
  assert.deepEqual(db.history(p), [])
  assert.deepEqual(p.tasks, [])
  assert.deepEqual(p.calls, {})
  assert.deepEqual(starts, [])
  assert.equal(await c.action(request), request.key)
  await drain()
  assert.equal(starts.length, 1)
  assert.equal(starts[0].threadId, lead.codex)
  assert.ok(!JSON.stringify(starts).includes(request.expectedTaskOwner))
})

test('queue activity preserves a reviewed draft and its independent decision pin', async (t) => {
  const { c, p, draft, starts } = fixture(t)
  const request = { ...draft('w1'), decisionRefs: [{ id: 'decision', revision: 2 }] }
  await c.action({
    type: 'pauseWorker',
    project: p.id,
    key: id(),
    worker: request.worker,
    paused: true,
    expectedRevision: 0,
  })
  await c.action({ type: 'task', project: p.id, key: id(), worker: 'Bao', title: 'Older client' })
  assert.equal(draft('w1').expectedTaskOwner, request.expectedTaskOwner)
  await assert.rejects(
    c.action({ ...request, decisionRefs: [{ id: 'decision', revision: 1 }] }),
    /decision changed/,
  )
  assert.equal(await c.action(request), request.key)
  assert.deepEqual(
    p.tasks.map((t) => t.worker),
    ['w1', 'w1'],
  )
  assert.deepEqual(p.tasks[1].decisionRefs, request.decisionRefs)
  assert.equal(Object.hasOwn(p.tasks[1], 'expectedTaskOwner'), false)
  assert.deepEqual(starts, [])
})

test('only exact, enforced requests replay after profile edits and a SQLite restart', async (t) => {
  const { c, p, draft, restart } = fixture(t)
  await c.action({ type: 'pause', project: p.id, key: id(), paused: true })
  const request = draft('w1')
  assert.deepEqual(await Promise.all([c.action(request), c.action({ ...request })]), [
    request.key,
    request.key,
  ])
  await c.action({ type: 'editWorker', project: p.id, key: id(), id: 'w1', name: 'Bao', role: 'Reviewer' })
  const next = restart()
  const current = next.draft('w1')
  assert.notEqual(current.expectedTaskOwner, request.expectedTaskOwner)
  const before = next.db.load()
  assert.equal(await next.c.action(request), request.key)
  for (const diff of [
    { title: 'different' },
    { worker: 'w0' },
    { expectedTaskOwner: current.expectedTaskOwner },
    { expectedTaskOwner: undefined },
  ])
    await assert.rejects(next.c.action({ ...request, ...diff }), /request key/)
  assert.deepEqual(next.db.load(), before)
  assert.equal(next.p.tasks.length, 1)
  assert.equal(next.db.history(next.p).filter((e) => e.kind === 'task').length, 1)
  assert.deepEqual(next.starts, [])
})

test('legacy hashes cannot prove enforcement, and a task pin cannot replace other guards', async (t) => {
  const { c, p, draft } = fixture(t)
  const request = draft()
  const github = { repo: 'org/app', kind: 'issue', number: 5 }
  for (const type of ['editTask', 'reassign', 'chat'])
    await assert.rejects(c.action({ ...request, type }), /only when creating/)
  for (const [expectedTaskOwner, expectedGitHubOwner] of [
    [request.expectedTaskOwner, 'invalid'],
    ['invalid', request.expectedTaskOwner],
  ])
    await assert.rejects(
      c.action({ ...request, github, expectedTaskOwner, expectedGitHubOwner }),
      /GitHub task recipient changed/,
    )
  const op = 'action:' + request.key
  for (const legacy of [{ result: request.key }, actionReceipt(request, request.key)]) {
    p.calls[op] = legacy
    await assert.rejects(c.action(request), /cannot confirm the reviewed task recipient/)
  }
  assert.deepEqual(p.tasks, [])
})
