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

async function interruptedRevision(t, { deferred, steer, before, after, revision, edit, moved } = {}) {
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
  checkout = { ...clean, ...after }
  const item = { id: id(), type: 'agentMessage', phase: 'final_answer', text: 'Verified the first response.' }
  c.route({ method: 'item/completed', params: { threadId: dev.codex, turnId: dev.run.turn, item } })
  assert.equal(dev.run.output, item.text)
  priorItems.push(item, starts[0])
  await c.finish(original, dev, { id: dev.run.turn, status: 'completed' })
  await flush()
  checkout = { ...clean, ...revision }
  if (moved) await act('pause', { paused: true })
  await act('resolve', {
    id: original.issues.find((i) => i.kind === 'review').id,
    revise: true,
    answer: feedback,
  })
  if (moved) {
    for (const worker of ['other', 'dev']) await act('reassign', { id: task, worker })
    await act('pause', { paused: false })
  }
  assert.equal(starts.length, 2)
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
