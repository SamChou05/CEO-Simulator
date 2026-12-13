import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { withMoveNote } from '../server/move-note.mjs'
import { submissionScope } from '../server/recovery/submission.mjs'
import { qualify } from '../server/accounts/handles.mjs'
import { CodexPool } from '../server/accounts/pool.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

// Keep the dispatch reservation exactly as written before turn/start.
// The scripted provider records a turn, but never returns its ID to Relay.
async function lost(t, { restart = true, pooled = false, move, source = 'failed', failedCommand } = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Fixture', '/private/checkout', 'main')
  const owner = pooled ? 'work' : 'default'
  const worker = id()
  project.workers.push({ id: worker, name: 'A', chat: [], accountId: owner, codex: qualify(owner, 'native') })
  if (move) project.workers.push({ id: 'source', name: 'A', chat: [], codex: 'origin' })
  db.save(project)
  const thread = { id: 'native', cwd: project.cwd, status: { type: 'idle' } }
  const page = { data: [], nextCursor: null }
  const calls = []
  const hooks = {}
  function client(account) {
    return Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        calls.push({ method, params, account })
        if (method === 'thread/read') {
          await hooks.metadata?.()
          return { thread }
        }
        if (method === 'turn/interrupt') {
          assert.deepEqual(params, { threadId: 'origin', turnId: 'source-turn' })
          return {}
        }
        if (method === 'turn/start') {
          if (params.threadId === 'origin') return { turn: { id: 'source-turn' } }
          page.data.unshift({
            id: 'remote-turn',
            status: 'completed',
            itemsView: 'full',
            items: [
              {
                type: 'userMessage',
                id: 'remote-user',
                clientId: params.clientUserMessageId,
                content: params.input,
              },
              { type: 'agentMessage', id: 'remote-agent', phase: 'final_answer', text: 'private reply' },
            ],
          })
          if (restart) return new Promise(() => {})
          throw new Error('private transport error')
        }
        if (method === 'thread/turns/list') {
          await hooks.history?.()
          return page
        }
        throw new Error('Unexpected call')
      },
    })
  }
  let c, remote
  function boot() {
    remote = client(owner)
    const provider = pooled
      ? new CodexPool([
          { id: 'default', name: 'Default', client: client('default') },
          { id: 'work', name: 'Work', client: remote },
        ])
      : remote
    c = new Coordinator(db, provider, undefined, { observeCheckout: () => ({ dirty: false }) })
  }
  boot()
  const act = (type, fields) => c.action({ type, key: id(), project: project.id, ...fields })
  c.bind = async () => {}
  const task = await act('task', { worker: move ? 'source' : worker, title: 'Private task 🪴' })
  await flush()
  if (move) {
    const [p] = c.projects
    if (failedCommand)
      c.route({
        method: 'item/completed',
        params: {
          threadId: 'origin',
          turnId: 'source-turn',
          item: { id: id(), type: 'commandExecution', command: 'false', status: 'completed', exitCode: 1 },
        },
      })
    if (source === 'restart') {
      boot()
      c.bind = async () => {}
    } else {
      if (source === 'interrupted')
        await act('interrupt', { worker: 'source', expectedTurnId: 'source-turn' })
      await c.finish(p, p.workers[1], { id: 'source-turn', status: source })
    }
    await flush()
    const [view] = c.snapshot().projects
    const [row] = view.tasks
    await act('reassign', {
      id: task,
      worker,
      expectedOwner: view.workers[0].missionVersion,
      expectedAssignmentVersion: row.assignmentVersion,
      expectedWorker: 'source',
      expectedStatus: source === 'failed' ? 'failed' : 'interrupted',
      expectedTurnId: null,
      moveNote: { attempt: row.attempts[0].id, ...move },
    })
    await flush()
  }
  if (restart) boot()
  const [p] = c.projects
  const [w] = p.workers
  const [job] = p.tasks
  const attempt = job.attempts.at(-1)
  assert.equal(job.status, restart ? 'interrupted' : 'failed')
  assert.equal(attempt.turn, undefined)
  assert.equal(attempt.recovery.thread, w.codex)
  assert.equal(page.data[0].items[0].clientId, attempt.id)
  assert.equal(calls.filter((x) => x.method === 'turn/start').length, move ? 2 : 1)
  calls.length = 0
  const read = () => act('readRecovery', { worker, task, attempt: attempt.id })
  return { db, c, p, w, job, attempt, read, calls, remote, thread, page, hooks }
}

for (const restart of [false, true])
  test(
    'a lost start yields only an observation ' + (restart ? 'after restart' : 'after RPC failure'),
    async (t) => {
      const f = await lost(t, { restart, pooled: restart })
      const { p, db, attempt, thread, page, calls } = f
      if (restart) thread.status.type = 'notLoaded'
      const saved = db.load()
      const before = structuredClone(p)
      const older = {
        id: 'prior',
        status: 'completed',
        itemsView: 'full',
        items: [{ ...page.data[0].items[0], id: 'old-user', clientId: 'other' }],
      }
      page.data.push(older)
      for (const status of ['completed', 'failed', 'interrupted', 'completed']) {
        page.data[0].status = status
        page.data[0].error = status === 'failed' ? { message: 'private error' } : null
        const result = await f.read()
        assert.deepEqual(result, {
          attempt: attempt.id,
          state: 'unknown',
          turn: undefined,
          files: [],
          truncated: false,
          checkedAt: result.checkedAt,
          summary: result.summary,
          startMatch: status,
        })
        assert.match(result.summary, new RegExp(status))
        assert.doesNotMatch(JSON.stringify(result), /private|remote-|native|prior/i)
        assert.deepEqual(
          calls.map((x) => x.method),
          ['thread/read', 'thread/turns/list', 'thread/read', 'thread/turns/list'],
        )
        assert.ok(
          calls.every(
            ({ account, params }) =>
              account === (restart ? 'work' : 'default') && params.threadId === 'native',
          ),
        )
        assert.ok(
          calls.filter((x) => x.method === 'thread/read').every((x) => x.params.includeTurns === false),
        )
        assert.deepEqual(calls[1].params, {
          threadId: 'native',
          sortDirection: 'desc',
          itemsView: 'full',
          limit: 25,
        })
        calls.length = 0
      }
      assert.deepEqual(p, before)
      assert.deepEqual(db.load(), saved)
    },
  )

async function unknown(f) {
  const result = await f.read()
  assert.equal(result.state, 'unknown')
  assert.equal(result.turn, undefined)
  assert.equal(result.startMatch, undefined)
  assert.equal(result.reply, undefined)
  assert.deepEqual(result.files, [])
  assert.doesNotMatch(JSON.stringify(result), /private|remote-|native/i)
  assert.ok(f.calls.every((x) => ['thread/read', 'thread/turns/list'].includes(x.method)))
}

test('ambiguous, partial, active or steered history never identifies the original submission', async (t) => {
  const f = await lost(t)
  const original = structuredClone(f.page)
  for (const change of [
    (p) => (p.nextCursor = 'more'),
    (p) => delete p.nextCursor,
    (p) => (p.truncated = true),
    (_, turn) => (turn.itemsView = 'notLoaded'),
    (_, turn) => (turn.threadId = 'wrong'),
    (_, turn) => (turn.status = 'inProgress'),
    (_, turn) => (turn.status = 'unknown'),
    (_, turn) => (turn.error = { message: 'private error' }),
    (_, turn, user) => (user.turnId = 'other'),
    (_, turn, user) => (user.content[0].text += ' changed'),
    (_, turn, user) => delete user.clientId,
    (_, turn, user) => turn.items.push({ ...user, id: 'steer', clientId: 'different' }),
    (_, turn) => turn.items.reverse(),
    (_, turn) => turn.items.push({ id: 'peer-action', type: 'dynamicToolCall' }),
    (_, turn) => turn.items.push({ id: 'compacted', type: 'contextCompaction' }),
    (p, turn) => p.data.push({ ...turn, id: 'prior', itemsView: 'notLoaded', items: [] }),
    (p, turn, user) => p.data.push({ ...turn, id: 'old', items: [{ ...user, id: 'old-user' }] }),
    (p, turn, user) =>
      p.data.unshift({ ...turn, id: 'new', items: [{ ...user, id: 'new-user', clientId: 'another' }] }),
    (p, turn, user) => p.data.push({ ...turn, items: [{ ...user, id: 'old-user', clientId: 'different' }] }),
  ]) {
    Object.assign(f.page, structuredClone(original))
    delete f.page.truncated
    change(f.page, f.page.data[0], f.page.data[0].items[0])
    await unknown(f)
  }
  Object.assign(f.page, original)
  f.hooks.history = () => {
    throw new Error('private diagnostic')
  }
  await unknown(f)
  delete f.hooks.history
  f.thread.status.type = 'active'
  await unknown(f)
  f.thread.status.type = 'idle'
  f.thread.cwd = '/unrelated'
  await unknown(f)
})

test('unbound, unsupported and ambiguous local attempts make no history calls', async (t) => {
  for (const change of [
    (f) => delete f.attempt.recovery,
    (f) => (f.attempt.recovery.task = 'wrong'),
    (f) => (f.attempt.recovery.version = 'changed'),
    (f) => (f.job.expected += 'changed'),
    (f) => (f.job.planOnly = true),
    (f) => (f.job.continuation = 'follow up'),
    (f) => (f.attempt.deferred = ['private']),
    (f) => f.p.messages.push({ id: 'peer', task: f.job.id, state: 'acted' }),
    (f) => (f.p.issues[0].stop = { active: true }),
    (f) => f.p.issues.push({ ...f.p.issues[0] }),
    (f) => (f.w.imported = true),
    (f) => (f.w.provider = 'claude'),
    (f) => (f.attempt.provider = 'claude'),
    (f) => f.p.workers.push({ ...f.w, id: 'other' }),
    (f) => f.p.tasks.push({ ...f.job, id: 'duplicate-attempt' }),
    (f) => (f.p.usage.workers['worker:' + f.w.id].key = 'other'),
    (f) => f.w.chat.push({ id: f.attempt.id, role: 'peer', text: f.job.title }),
    (f) => (f.remote.accountChanged = true),
    (f) => (f.remote.signedIn = false),
    (f) =>
      f.c.threadActivity.observe({
        method: 'turn/started',
        params: { threadId: f.w.codex, turn: { id: 'active' } },
      }),
  ]) {
    const f = await lost(t)
    change(f)
    await unknown(f)
    assert.deepEqual(f.calls, [], String(change))
  }
  const f = await lost(t, { pooled: true })
  delete f.attempt.accountId
  await unknown(f)
  assert.deepEqual(f.calls, [])
})

test('a conflicting local turn or stale binding before the last RPC settles suppresses the observation', async (t) => {
  for (const change of [
    (f) => (f.job.title += ' changed'),
    (f) => f.p.messages.push({ id: 'other', attempts: [{ id: 'bound', turn: 'remote-turn' }] }),
    (f) => (f.remote.accountChanged = true),
    (f) => f.c.connection++,
    (f) => (f.p.issues[0].stop = {}),
    (f) => f.p.workers.push({ ...f.w }),
    (f) => (f.p.issues[0].closed = 'Dismissed'),
    (f) => (f.thread.status.type = 'active'),
    (f) => (f.thread.updatedAt = 999),
    (f) => (f.attempt.recovery.version = 'different'),
  ]) {
    const f = await lost(t)
    let reads = 0
    f.hooks.metadata = () => {
      if (++reads === 2) change(f)
    }
    await unknown(f)
    assert.equal(reads, 2, String(change))
  }
  const f = await lost(t)
  f.hooks.history = () => (f.w.run = { task: f.job.id })
  await assert.rejects(f.read, /latest interrupted/)
  assert.equal(f.calls.length, 2)
})

test('account collision and wrong profile', async (t) => {
  const f = await lost(t, { pooled: true })
  const row = f.page.data[0]
  row.threadId = row.items[0].threadId = f.page.threadId = 'native'
  assert.equal((await f.read()).startMatch, 'completed')
  const w = { id: 'default-worker', name: 'Another', codex: 'native', accountId: 'default', chat: [] }
  const other = {
    id: 'other-attempt',
    worker: w.id,
    cwd: f.p.cwd,
    accountId: 'default',
    status: 'completed',
    startedAt: 1,
    endedAt: 2,
    turn: row.id,
    recovery: { thread: w.codex, task: 'other-task', version: '0'.repeat(64) },
  }
  f.p.workers.push(w)
  f.p.tasks.push({
    id: 'other-task',
    worker: w.id,
    title: 'Earlier',
    deps: [],
    status: 'completed',
    attempts: [other],
  })
  assert.equal((await f.read()).startMatch, 'completed')
  other.turn = 'another'
  assert.equal((await f.read()).startMatch, 'completed')
  other.turn = row.id
  w.accountId = other.accountId = 'work'
  w.codex = other.recovery.thread = qualify('work', 'another')
  assert.equal((await f.read()).startMatch, undefined)
  assert.ok(f.calls.every((c) => c.account === 'work'))
})
test('second submission between history and final metadata', async (t) => {
  const f = await lost(t, { pooled: true })
  f.thread.updatedAt = 1700000000
  let n = 0
  f.hooks.metadata = () => {
    if (++n !== 2) return
    const turn = {
      ...structuredClone(f.page.data[0]),
      id: 'newer',
      status: 'interrupted',
      items: [{ ...structuredClone(f.page.data[0].items[0]), id: 'second-input' }],
    }
    f.page.data.unshift(turn)
    for (const method of ['turn/started', 'turn/completed'])
      f.c.threadActivity.observe({ method, params: { threadId: f.w.codex, turn } })
  }
  const before = structuredClone(f.p)
  const result = await f.read()
  assert.equal(result.startMatch, undefined)
  assert.equal(result.state, 'unknown')
  assert.equal(result.turn, undefined)
  assert.deepEqual(f.p, before)
  assert.equal(f.page.data.length, 2)
  assert.equal((await f.read()).startMatch, undefined)
})
test('moved Work binding before final read settles rejects without reading Default', async (t) => {
  const f = await lost(t, { pooled: true })
  let n = 0
  f.hooks.metadata = () => {
    if (++n === 2) {
      f.w.codex = 'native'
      f.w.accountId = 'default'
    }
  }
  await assert.rejects(f.read(), /thread|account/i)
  assert.equal(f.calls.length, 3)
  assert.ok(f.calls.every((c) => c.account === 'work'))
})

test('activity on the correct thread is a reason to wait, never attribution to this attempt', async (t) => {
  const f = await lost(t)
  f.thread.status = { type: 'active', activeFlags: ['waitingOnApproval'] }
  const r = await f.read()
  assert.equal(r.startMatch, undefined)
  assert.equal(r.state, 'unknown')
  assert.equal(r.threadActive, true)
  assert.equal(r.turn, undefined)
  assert.deepEqual(
    f.calls.map((c) => c.method),
    ['thread/read'],
  )
  f.thread.cwd = '/other'
  assert.equal((await f.read()).threadActive, undefined)
})

const note = {
  completed: 'Private analysis',
  remaining: 'Check one file.\nThen verify.',
  caution: 'No changes yet.',
}
test('a failed command on the source leaves the moved submission independently inspectable', async (t) => {
  const f = await lost(t, { move: note, failedCommand: true })
  assert.equal(f.job.attempts[0].recoveryConflict, true)
  assert.equal(f.attempt.recoveryConflict, undefined)
  assert.equal((await f.read()).startMatch, 'completed')
})

test('a moved submission checks only the recipient and never binds, previews or replays a turn', async (t) => {
  for (const restart of [true, false]) {
    const f = await lost(t, { move: note, pooled: true, restart, source: restart ? 'failed' : 'restart' })
    const { p, c, db, job, attempt, page, calls } = f
    assert.match(attempt.recovery.moveSubmission, /^[a-f0-9]{64}$/)
    const [snapshot] = c.snapshot().projects
    const [task] = snapshot.tasks
    assert.equal(
      submissionScope(snapshot, task, snapshot.workers[0], task.attempts[1], task.assignmentVersion)?.hold.id,
      p.issues[0].id,
    )
    const user = page.data[0].items[0]
    assert.equal(user.content[0].text, withMoveNote(job.title, note))
    const before = structuredClone(p)
    const saved = db.load()
    const result = await f.read()
    assert.equal(result.startMatch, 'completed')
    assert.equal(result.state, 'unknown')
    assert.equal(result.turn, undefined)
    assert.doesNotMatch(JSON.stringify(result), /private|remote-|native|continuation|caution/i)
    assert.deepEqual(
      calls.map((c) => c.method),
      ['thread/read', 'thread/turns/list', 'thread/read', 'thread/turns/list'],
    )
    assert.ok(calls.every((c) => c.account === 'work' && c.params.threadId === 'native'))
    const denied = await c.action({
      type: 'reviewRecovery',
      key: id(),
      project: p.id,
      worker: job.worker,
      task: job.id,
      attempt: attempt.id,
      turn: page.data[0].id,
      expectedAssignmentVersion: task.assignmentVersion,
    })
    assert.equal(denied.eligible, false)
    assert.equal(calls.length, 4)
    assert.deepEqual(p, before)
    assert.deepEqual(db.load(), saved)
    user.content[0].text = job.title
    await unknown(f)
    user.content[0].text = withMoveNote(job.title, note)
    f.w.chat.push({ id: attempt.id, role: 'user', text: job.title })
    calls.length = 0
    await unknown(f)
    assert.deepEqual(calls, [])
  }
})

test('a note must still name exactly the same failed source, assignment and recipient', async (t) => {
  for (const change of [
    ({ attempt }) => delete attempt.recovery.moveSubmission,
    ({ attempt }) => (attempt.moveNote.completed += ' '),
    ({ attempt }) => attempt.moveNote.atMove.revision++,
    ({ attempt }) => (attempt.moveNote.worker = 'source'),
    ({ attempt }) => (attempt.moveNote.holdForBrief = true),
    ({ attempt }) => (attempt.moveNote.evidence = []),
    ({ attempt }) => (attempt.moveNote.omitResults = []),
    ({ job, attempt }) => {
      job.attempts[0].id = attempt.moveNote.attempt = id()
    },
    ({ job }) => (job.attempts[0].turn = id()),
    ({ job }) => (job.attempts[0].recovery.version = 'f'.repeat(32)),
    ({ p }) => (p.workers[1].archived = true),
    ({ p }) => (p.workers[1].instructions = 'Other instructions'),
    ({ p }) => (p.workers[1].provider = 'claude'),
    ({ p, job }) => (p.workers[1].codex = job.attempts[0].recovery.thread = 'other-origin'),
    ({ job }) => job.deps.push('pending'),
    ({ job }) => (job.evidence = { kind: 'github', text: 'private', edited: false }),
    ({ p }) => (p.workers[1].accountId = 'work'),
    ({ p }) => p.workers.push({ ...p.workers[1] }),
    ({ w }) => (w.profileRevision = 1),
    ({ job }) => (job.files = 'changed'),
    ({ p, job }) => p.messages.push({ id: id(), attempt: job.attempts[0].id, state: 'acted' }),
    ({ p, job }) => (p.calls.x = { steer: { attempt: job.attempts[0].id } }),
    ({ p, job }) =>
      p.issues.push({ id: id(), task: job.id, worker: 'source', kind: 'permission', closed: 'Allowed' }),
  ]) {
    const f = await lost(t, { move: note, pooled: true })
    change(f)
    await unknown(f)
    assert.deepEqual(f.calls, [], String(change))
  }
  const complex = await lost(t, { move: { ...note, skipDeferred: true } })
  assert.equal(complex.attempt.recovery.moveSubmission, undefined)
  await unknown(complex)
  assert.deepEqual(complex.calls, [])
})

test('a changed source or note during the last history read invalidates a match', async (t) => {
  for (const change of [
    (f) => (f.attempt.moveNote.caution += ' Edited.'),
    (f) => (f.job.attempts[0].id = f.attempt.moveNote.attempt = id()),
    (f) => (f.p.workers[1].profileRevision = 2),
  ]) {
    const f = await lost(t, { move: note })
    let n = 0
    f.hooks.history = () => {
      if (++n === 2) change(f)
    }
    await unknown(f)
    assert.equal(n, 2)
  }
})

test('a confirmed manual interrupt has no prior issue and requires the exact original activity', async (t) => {
  const f = await lost(t, { move: note, source: 'interrupted', pooled: true })
  const { p, job, attempt, c, calls } = f
  assert.equal(p.issues.length, 1)
  const [prior] = job.attempts
  const [move, stop, start] = p.events.filter((e) => e.kind === 'task' && e.ref === job.id)
  assert.equal(start.startedAttempt, prior.id)
  assert.equal(prior.status, 'interrupted')
  assert.match(attempt.recovery.moveSubmission, /^[a-f0-9]{64}$/)
  const [snapshot] = c.snapshot().projects
  const [task] = snapshot.tasks
  assert.ok(submissionScope(snapshot, task, snapshot.workers[0], task.attempts[1], task.assignmentVersion))
  for (const event of [move, stop, start]) event.text = 'Translated label'
  assert.equal((await f.read()).startMatch, 'completed')
  calls.length = 0
  const original = p.events
  for (const events of [
    original.filter((e) => e !== stop),
    original.filter((e) => e !== start),
    [...original, start],
    original.map((e) => (e === move ? { ...e, id: id() } : e)),
    original.map((e) => (e === stop ? { ...e, worker: job.worker } : e)),
  ]) {
    p.events = events
    await unknown(f)
    assert.equal(calls.length, 0)
  }
})

test('only complete history within both limits can identify an unacknowledged submission', async (t) => {
  const f = await lost(t, { pooled: true })
  const { page, calls, db, p, attempt } = f
  const saved = db.load()
  const before = structuredClone(p)
  const [first] = page.data
  const old = () => ({ ...first, id: id(), items: [{ ...first.items[0], id: id(), clientId: id() }] })
  page.data.push(...Array.from({ length: 24 }, old))
  while (first.items.length < 100) first.items.push({ id: id(), type: 'reasoning' })
  assert.equal((await f.read()).startMatch, 'completed')

  async function limited(expectedReads = 1) {
    calls.length = 0
    const result = await f.read()
    assert.equal(result.truncated, true)
    assert.equal(result.state, 'unknown')
    assert.equal(result.startMatch, undefined)
    assert.equal(result.turn, undefined)
    assert.equal(result.reply, undefined)
    assert.deepEqual(result.files, [])
    assert.match(result.summary, /25 turns.*100 items.*original conversation.*checkout/)
    assert.doesNotMatch(JSON.stringify(result), /private|remote-|native/)
    assert.equal(calls.filter((c) => c.method === 'thread/turns/list').length, expectedReads)
    assert.ok(calls.every((c) => ['thread/read', 'thread/turns/list'].includes(c.method) && !c.params.cursor))
  }

  // A duplicate on the unseen page must invalidate even a perfect first match.
  const duplicate = old()
  duplicate.items[0].clientId = attempt.id
  const all = [...page.data, duplicate]
  f.hooks.history = () => {
    page.data = all.slice(0, 25)
    page.nextCursor = all.length > 25 ? 'private cursor' : null
  }
  await limited()
  delete f.hooks.history
  page.nextCursor = null
  page.data = all
  await limited()
  page.data.pop()
  first.items.push({ id: id(), type: 'reasoning' })
  await limited()
  first.items.pop()

  let reads = 0
  f.hooks.history = () => {
    if (++reads === 2) page.nextCursor = 'private late cursor'
  }
  await limited(2)
  assert.deepEqual(p, before)
  assert.deepEqual(db.load(), saved)

  // Untrusted or stale metadata must not be promoted to a limit diagnosis.
  f.hooks.history = () => {
    page.threadId = 'different'
  }
  assert.equal((await f.read()).truncated, false)
  delete page.threadId
  f.hooks.history = () => {
    f.remote.accountChanged = true
  }
  assert.equal((await f.read()).truncated, false)
})
