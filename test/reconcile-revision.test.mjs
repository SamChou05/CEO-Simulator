import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const title = 'Review the schema'
const feedback = 'Check the list endpoint too.\nConfirm its response shape.'
const reply = 'Verified both response shapes.'

const assignment = { worker: 'dev', title, review: true, expected: 'Report findings', files: 'src/list.ts' }
const clean = { branch: 'main', revision: 'a'.repeat(40), dirty: false }

async function interruptedRevision(t, options = {}) {
  const { deferred, steer, before, after, revision, edit, moved } = options
  const { events, summary, restartAtReview, interruptedEvents } = options
  let checkout = { ...clean, ...before }
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Recovery', '/fixture', 'main')
  seed.workers.push({ id: 'dev', name: 'Dev', codex: 'thread', chat: [] })
  if (moved) seed.workers.push({ id: 'other', name: 'Other', codex: 'other-thread', chat: [] })
  db.save(seed)
  const starts = []
  const calls = []
  const turns = []
  const priorItems = []
  const final = { id: id(), type: 'agentMessage', phase: 'final_answer', text: reply }
  let c
  async function rpc(method, params) {
    calls.push(method)
    assert.equal(params.threadId, 'thread')
    if (method === 'turn/start') {
      starts.push({
        id: id(),
        type: 'userMessage',
        clientId: params.clientUserMessageId,
        content: structuredClone(params.input),
      })
      const turn = { id: id(), status: 'completed' }
      turns.unshift(turn)
      return { turn: { id: turn.id } }
    }
    if (method === 'thread/name/set') return {}
    if (method === 'turn/steer') return { turnId: params.expectedTurnId }
    if (method === 'thread/read') return { thread: { id: 'thread', cwd: seed.cwd, status: { type: 'idle' } } }
    if (method === 'thread/turns/list') return { data: turns, nextCursor: null }
    assert.equal(method, 'thread/items/list')
    if (params.turnId === turns[1]?.id)
      return { data: priorItems.map((item) => ({ turnId: params.turnId, item })), nextCursor: null }
    assert.equal(params.turnId, turns[0].id)
    return { data: [final, starts[1]].map((item) => ({ turnId: params.turnId, item })), nextCursor: null }
  }
  function restart() {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true, rpc })
    c = new Coordinator(db, client, undefined, {
      observeCheckout: () => ({ ...checkout }),
    })
    c.bind = async () => {}
    client.emit('ready')
  }
  const act = async (type, fields) => {
    const result = await c.action({ type, project: seed.id, key: id(), ...fields })
    await flush()
    return result
  }
  restart()
  if (deferred) await act('message', { to: 'dev', kind: 'message', defer: true, text: 'Private finding' })
  const task = await act('task', assignment)
  const [original] = c.projects
  const [dev] = original.workers
  if (deferred) c.agent(original, dev, 'relay_ack', { id: original.messages[0].id, result: 'Read' })
  if (steer)
    await act('chat', {
      worker: dev.id,
      expectedTurnId: dev.run.turn,
      text: 'Check the read endpoint first.',
    })
  if (edit) {
    const item = {
      id: id(),
      type: 'fileChange',
      changes: [{ kind: { type: 'update' }, path: '/fixture/src/list.ts', diff: '-old\n+new' }],
    }
    for (const [method, status] of [
      ['item/started', 'inProgress'],
      ['item/completed', 'completed'],
    ])
      c.route({ method, params: { threadId: dev.codex, turnId: dev.run.turn, item: { ...item, status } } })
    assert.ok(original.events.some((e) => e.kind === 'file'))
  }
  for (const [method, params] of events?.(starts[0]) ?? [])
    c.route({ method, params: { threadId: dev.codex, turnId: dev.run.turn, ...params } })
  checkout = { ...clean, ...after }
  const item = { id: id(), type: 'agentMessage', phase: 'final_answer', text: 'Verified the first response.' }
  c.route({ method: 'item/completed', params: { threadId: dev.codex, turnId: dev.run.turn, item } })
  assert.equal(dev.run.output, item.text)
  priorItems.push(item, starts[0])
  // The later history RPC returns only the prompt and answer, even if Relay
  // observed other activity in the first turn's notifications or summary.
  const turn = { id: dev.run.turn, status: 'completed' }
  if (summary) turn.items = [starts[0], ...summary(starts[0]), item]
  c.route({ method: 'turn/completed', params: { threadId: dev.codex, turn } })
  await flush()
  if (restartAtReview) restart()
  const review = c.projects[0].issues.find((i) => i.kind === 'review')
  assert.equal(review.result, item.text)
  checkout = { ...clean, ...revision }
  if (moved) await act('pause', { paused: true })
  await act('resolve', {
    id: review.id,
    revise: true,
    answer: feedback,
  })
  if (moved) {
    for (const worker of ['other', 'dev']) await act('reassign', { id: task, worker })
    await act('pause', { paused: false })
  }
  assert.equal(starts.length, 2)
  // No other save between the last notification and a process restart.
  const writes = t.mock.method(db, 'save')
  const send = (method, params) =>
    c.route({ method, params: { threadId: 'thread', turnId: turns[0].id, ...params } })
  send('item/started', { item: starts[1] })
  send('item/completed', { item: starts[1] })
  send('turn/diff/updated', { diff: 'PRIVATE_DIFF', turnId: turns[1].id })
  send('turn/diff/updated', { diff: 'PRIVATE_DIFF', threadId: 'other-thread' })
  assert.equal(writes.mock.callCount(), 0)
  if (interruptedEvents) {
    const before = db.load()[0]
    for (const [method, params] of interruptedEvents(starts[1])) send(method, params)
    assert.equal(writes.mock.callCount(), 1)
    before.tasks[0].attempts[1].recoveryConflict = true
    assert.deepEqual(db.load()[0], before)
  }
  writes.mock.restore()
  restart()
  const [p] = c.projects
  const [row] = p.tasks
  const target = {
    task,
    worker: 'dev',
    turn: turns[0].id,
    attempt: starts[1].clientId,
    expectedAssignmentVersion: c.snapshot().projects[0].tasks[0].assignmentVersion,
  }
  assert.equal(row.status, 'interrupted')
  const input = p.workers[0].chat.find((r) => r.id === target.attempt)
  assert.equal(input.text, starts[1].content[0].text)
  assert.ok(input.text.endsWith(feedback))
  return { act, target, p, row, input, starts, calls, turns, c, priorItems, final }
}

test('a lost Send back completion can return to review only for the exact submitted revision', async (t) => {
  const { act, target, row, starts, p } = await interruptedRevision(t)
  const prior = structuredClone(p.issues.find((i) => i.kind === 'review'))
  const { task, worker, attempt } = target
  const checked = await act('readRecovery', { task, worker, attempt })
  assert.equal(checked.state, 'completed')
  assert.equal(checked.reply, reply)
  const preview = await act('reviewRecovery', target)
  assert.equal(preview.eligible, true, preview.reason)
  assert.match(preview.revisionProof, /^[a-f0-9]{64}$/)
  assert.equal(preview.revisionProof, row.attempts.at(-1).recovery.revision)
  assert.equal(preview.reply, reply)
  assert.deepEqual(preview.checkout, clean)
  const request = { ...target, review: preview.review }
  const review = await act('recoverResult', request)
  assert.equal(await act('recoverResult', request), review)
  assert.equal(row.status, 'blocked')
  assert.equal(row.result, reply)
  assert.deepEqual(
    p.issues.find((i) => i.id === prior.id),
    prior,
  )
  assert.deepEqual(
    p.issues.filter((i) => !i.closed).map((i) => i.id),
    [review],
  )
  assert.equal(p.workers[0].chat.filter((i) => i.text === reply).length, 1)
  await act('resolve', { id: review, answer: 'Accept result' })
  assert.equal(row.status, 'completed')
  assert.equal(starts.length, 2)
  assert.equal(p.usage.roots['task:' + task].total, 2)
})

test('title alone is never a revision, in Codex history or in local chat', async (t) => {
  const { act, target, input, starts, turns, row, p } = await interruptedRevision(t)
  const rpc = starts[1].content[0]
  const prompt = rpc.text
  rpc.text = title
  assert.match((await act('reviewRecovery', target)).reason, /original input/)
  rpc.text = prompt
  input.text = title
  assert.match((await act('reviewRecovery', target)).reason, /conversation/)
  input.text = prompt
  const { chat } = p.workers[0]
  chat.push({ role: 'agent', text: 'Another result', id: id(), completedReply: true })
  assert.equal((await act('reviewRecovery', target)).eligible, false)
  chat.pop()
  turns.splice(1, 0, { id: id(), status: 'completed' })
  assert.equal((await act('reviewRecovery', target)).eligible, false)
  assert.equal(row.status, 'interrupted')
})

test('editing revision feedback after inspection invalidates the review even with a fresh assignment version', async (t) => {
  const { act, target, c, row, starts } = await interruptedRevision(t)
  const { review } = await act('reviewRecovery', target)
  assert.ok(review)
  await act('editTask', {
    ...assignment,
    id: row.id,
    deps: [],
    expectedAssignmentVersion: target.expectedAssignmentVersion,
    revisionFeedback: 'Only confirm the list endpoint.',
  })
  await assert.rejects(act('recoverResult', { ...target, review }), /changed/)
  const expectedAssignmentVersion = c.snapshot().projects[0].tasks[0].assignmentVersion
  assert.notEqual(expectedAssignmentVersion, target.expectedAssignmentVersion)
  assert.equal((await act('reviewRecovery', { ...target, expectedAssignmentVersion })).eligible, false)
  assert.equal(row.status, 'interrupted')
  assert.equal(starts.length, 2)
})

test('an acted deferred receipt, direct steer or move away and back blocks the revision', async (t) => {
  for (const options of [{ deferred: true }, { steer: true }, { moved: true }]) {
    const { p, row, act, target, calls } = await interruptedRevision(t, options)
    const [first] = row.attempts
    if (options.deferred) {
      const [receipt] = p.messages
      assert.equal(receipt.state, 'acted')
      assert.equal(receipt.attempt, first.id)
      assert.equal(receipt.task, undefined)
      assert.deepEqual(first.deferred, [receipt.id])
      assert.equal(first.recovery, undefined)
    } else if (options.steer) assert.ok(Object.values(p.calls).some((r) => r.steer?.attempt === first.id))
    else {
      assert.equal(row.worker, first.worker)
      assert.ok(p.events.some((e) => e.kind === 'task' && e.ref === row.id && e.worker === 'other'))
    }
    const before = calls.length
    assert.equal((await act('reviewRecovery', target)).eligible, false)
    assert.equal(calls.length, before)
  }
})

test('legacy or contradictory revision evidence is rejected before history reads', async (t) => {
  const { p, c, act, target, calls } = await interruptedRevision(t)
  const before = calls.length
  for (const change of [
    ({ a }) => delete a.recovery.revision,
    ({ prior }) => delete prior.recovery,
    ({ prior }) => (prior.recovery.thread = id()),
    ({ prior }) => (prior.recoveryConflict = true),
    ({ prior }) => (prior.recovery.version = 'a'.repeat(32)),
    ({ prior }) => (prior.unconfirmed = [{ kind: 'file' }]),
    ({ prior, p }) => (p.calls.extra = { steer: { attempt: prior.id, state: 'uncertain' } }),
    ({ prior }) => (prior.concurrent = true),
    ({ a }) => (a.concurrent = true),
    ({ prior, p }) => (p.events = p.events.filter((e) => e.startedAttempt !== prior.id)),
    ({ prior, p }) => p.events.push({ ...p.events.find((e) => e.startedAttempt === prior.id) }),
    ({ prior, p }) => (p.calls.request = { run: prior.id, issue: id() }),
    ({ prior }) => delete prior.before,
    ({ prior }) => delete prior.after,
    ({ prior }) => (prior.after.revision = 'b'.repeat(40)),
    ({ prior }) => (prior.after.branch = 'other'),
    ({ prior }) => (prior.before.dirty = true),
    ({ prior }) => (prior.after.error = 'unknown'),
    ({ a, prior }) => {
      for (const state of [prior.before, prior.after, a.before]) state.branch = 'other'
    },
    ({ row }) => (row.warned = true),
    ({ prior, p }) => p.messages.push({ id: id(), senderAttempt: prior.id, state: 'acted' }),
    ({ prior }) => (prior.deliveries = [id()]),
    ({ prior }) => (prior.dismissedQuestion = true),
    ({ prior, p }) => p.messages.push({ id: id(), attempt: prior.id, state: 'acted' }),
    ({ prior, p }) =>
      p.issues.push({
        id: id(),
        kind: 'input',
        worker: prior.worker,
        at: prior.startedAt,
        request: 0,
        closed: 'Expired',
      }),
    ({ prior, p }) =>
      p.issues.push({
        id: id(),
        kind: 'permission',
        task: target.task,
        at: prior.startedAt,
        closed: 'Allowed',
      }),
    ({ review }) => (review.closed += ' More'),
    ({ review }) => (review.result += ' More'),
    ({ review }) => (review.revisionReceipt.attempt = id()),
    ({ review, p }) => p.issues.push({ ...review, id: id() }),
    ({ row }) => (row.continuation = 'A different continuation'),
    ({ a }) => (a.unconfirmed = [{ kind: 'command' }]),
    ({ row, p }) => p.tasks.push({ id: id(), parent: row.id }),
  ]) {
    const copy = structuredClone(p)
    c.projects[0] = copy
    const [row] = copy.tasks
    const [prior, a] = row.attempts
    change({ p: copy, row, prior, a, review: copy.issues.find((i) => i.kind === 'review') })
    const report = await act('reviewRecovery', target)
    assert.equal(report.eligible, false, String(change))
    assert.equal(calls.length, before, String(change))
  }
})

test('a clean revision checkout cannot erase original checkout drift or file edits', async (t) => {
  for (const options of [
    { revision: { branch: 'other' } },
    { revision: { revision: 'b'.repeat(40) } },
    { before: { dirty: true } },
    { after: { dirty: true } },
    { after: { revision: undefined } },
    { edit: true, after: { dirty: true } },
    { edit: true },
  ]) {
    const { act, target, calls, row } = await interruptedRevision(t, options)
    const before = calls.length
    assert.equal((await act('reviewRecovery', target)).eligible, false, JSON.stringify(options))
    assert.equal(calls.length, before)
    assert.equal(row.status, 'interrupted')
  }
})

const toolMessage = () => ({
  type: 'agentMessage',
  id: id(),
  phase: 'final_answer',
  delivery: { type: 'tool' },
  text: 'PRIVATE_TOOL',
})

test('a conflict on the interrupted revision persists once before the dropped completion', async (t) => {
  const steer = { id: id(), type: 'userMessage', content: [{ type: 'text', text: 'PRIVATE_STEER' }] }
  for (const interruptedEvents of [
    () => [
      ['item/started', { item: steer }],
      ['item/completed', { item: steer }],
    ],
    () => [
      ['turn/diff/updated', { diff: 'PRIVATE_DIFF' }],
      ['turn/diff/updated', { diff: '' }],
    ],
    () => [['item/started', { item: toolMessage() }]],
    (input) => [['item/completed', { item: { ...input, content: [{ type: 'text', text: title }] } }]],
    (input) => [['item/completed', { item: { ...input, id: id() } }]],
    (input) => [['item/completed', { item: { ...input, turnId: 'wrong-turn' } }]],
    (input) => [['item/completed', { item: { ...input, threadId: 'wrong-thread' } }]],
  ]) {
    const { act, target, calls, row, starts } = await interruptedRevision(t, { interruptedEvents })
    assert.ok(row.attempts[1].recovery.revision)
    const before = calls.length
    const preview = await act('reviewRecovery', target)
    assert.equal(preview.eligible, false)
    assert.equal(preview.reply, undefined)
    assert.equal(calls.length, before)
    assert.equal(row.status, 'interrupted')
    assert.equal(row.result, undefined)
    assert.equal(starts.length, 2)
  }
})

test('a later clean transcript cannot erase activity observed before Send back', async (t) => {
  const edit = {
    id: id(),
    type: 'fileChange',
    status: 'completed',
    changes: [{ path: '/fixture/src/list.ts', diff: 'PRIVATE_PATCH' }],
  }
  const steer = { id: id(), type: 'userMessage', content: [{ type: 'text', text: 'PRIVATE_INPUT' }] }
  for (const options of [
    { summary: () => [edit] },
    { summary: () => [steer] },
    { summary: (first) => [{ ...first, id: id() }] },
    { summary: (first) => [first] },
    { summary: () => [{ id: id(), type: 'agentMessage', phase: 'final_answer', text: 'PRIVATE_ANSWER' }] },
    { summary: () => [{ id: id(), type: 'commandExecution', status: 'completed', exitCode: 1 }] },
    { summary: () => [{ id: id(), type: 'dynamicToolCall', arguments: 'PRIVATE_ARGUMENTS' }] },
    { events: () => [['item/started', { item: steer }]] },
    { events: () => [['item/started', { item: toolMessage() }]] },
    { events: () => [['item/completed', { item: steer }]] },
    {
      events: (first) => [
        ['item/started', { item: first }],
        ['item/completed', { item: { ...first, id: id() } }],
      ],
    },
    { events: () => [['item/fileChange/patchUpdated', { itemId: edit.id, changes: edit.changes }]] },
    { events: () => [['turn/diff/updated', { diff: 'PRIVATE_PATCH' }]] },
    { events: () => [['item/completed', { item: { id: id(), type: 'contextCompaction' } }]] },
  ]) {
    const { act, target, calls, row, starts, p } = await interruptedRevision(t, {
      ...options,
      restartAtReview: true,
    })
    const before = calls.length
    const preview = await act('reviewRecovery', target)
    assert.equal(preview.eligible, false)
    assert.equal(preview.reply, undefined)
    assert.equal(row.attempts[0].recoveryConflict, true)
    assert.equal(row.attempts[1].recovery.revision, undefined)
    assert.equal(row.status, 'interrupted')
    assert.equal(row.result, undefined)
    assert.equal(calls.length, before)
    assert.equal(starts.length, 2)
    assert.doesNotMatch(JSON.stringify({ p, preview }), /PRIVATE_/)
  }
})

test('repeated notifications for the original input and successful commands remain eligible', async (t) => {
  const command = { id: id(), type: 'commandExecution', command: 'true', status: 'completed', exitCode: 0 }
  const { act, target, starts, row } = await interruptedRevision(t, {
    restartAtReview: true,
    events: (first) => [
      ['item/started', { item: first }],
      ['item/completed', { item: first }],
      ['item/completed', { turnId: 'another', item: { ...first, id: id() } }],
      ['item/started', { item: { ...command, status: 'inProgress', exitCode: null } }],
      ['item/completed', { item: command }],
    ],
    summary: () => [
      { type: 'reasoning', id: id() },
      { type: 'agentMessage', id: id(), phase: 'commentary', text: 'Checking' },
      command,
    ],
  })
  const preview = await act('reviewRecovery', target)
  assert.ok(preview.eligible, preview.reason)
  await act('recoverResult', { ...target, review: preview.review })
  assert.equal(row.result, reply)
  assert.equal(starts.length, 2)
})

test('recovery rechecks the current checkout and original observations after async reads', async (t) => {
  const { act, target, c, row, starts } = await interruptedRevision(t)
  for (const drift of [{ branch: 'other' }, { revision: 'b'.repeat(40) }, { dirty: true }, undefined]) {
    c.observeCheckout = () => ({ ...clean })
    const { review } = await act('reviewRecovery', target)
    assert.ok(review)
    c.observeCheckout = async () => {
      await flush()
      if (!drift) delete row.attempts[0].after
      return { ...clean, ...drift }
    }
    await assert.rejects(act('recoverResult', { ...target, review }), /checkout|changed/)
    assert.equal(row.status, 'interrupted')
    assert.equal(starts.length, 2)
  }
})

test('both turns must match the reviewed transcript, including activity missing from streamed items', async (t) => {
  for (const change of [
    ({ priorItems }) => priorItems.splice(1, 0, { id: id(), type: 'userMessage', content: [] }),
    ({ priorItems }) => priorItems.splice(1, 0, { id: id(), type: 'fileChange', status: 'completed' }),
    ({ priorItems }) => (priorItems[1].clientId = id()),
    ({ priorItems }) => (priorItems[0].text = 'A different answer'),
    ({ priorItems }) => (priorItems[0].id = id()),
    ({ priorItems, final }) => (final.id = priorItems[0].id),
    ({ final }) => (final.visibility = 'private'),
    ({ priorItems }) => (priorItems[0].hidden = true),
  ]) {
    const f = await interruptedRevision(t)
    const preview = await f.act('reviewRecovery', f.target)
    assert.ok(preview.eligible, preview.reason)
    change(f)
    await assert.rejects(f.act('recoverResult', { ...f.target, review: preview.review }))
    assert.equal(f.row.status, 'interrupted')
    assert.equal(f.row.result, undefined)
    assert.equal(f.starts.length, 2)
  }
})
