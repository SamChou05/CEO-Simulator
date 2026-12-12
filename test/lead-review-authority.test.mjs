import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

const work = { to: 'Builder', goal: 'Inspect changes', context: 'Review the API', expected: 'Report' }

function fixture(t, prepareWorktree, restored) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Review', '/fixture', 'main')
  // Leave room for another worker so capacity cannot mask a missing authority check.
  seed.workerLimit = 3
  seed.workers = ['Lead', 'Builder'].map((name) => ({
    id: name,
    name,
    role: name,
    codex: name,
    lead: name === 'Lead',
    chat: [],
  }))
  db.save(restored ?? seed)
  const starts = []
  const replies = new Map()
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.answer = (key, result) => replies.set(key, result)
  client.send = ({ id, error }) => replies.set(id, { error })
  client.rpc = async (method, params) => {
    if (method !== 'turn/start') return {}
    starts.push(params.threadId)
    return { turn: { id: id() } }
  }
  const c = new Coordinator(db, client, undefined, {
    prepareWorktree,
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async (_, w) => {
    w.codex ??= w.name
  }
  const [p] = c.projects
  const [lead, builder] = p.workers
  async function act(type, data) {
    const result = await c.action({ type, key: id(), project: p.id, ...data })
    await flush()
    return result
  }
  function request(tool, args = {}, callId = id()) {
    const key = id()
    client.emit('request', {
      id: key,
      method: 'item/tool/call',
      params: { threadId: lead.codex, turnId: lead.run.turn, tool, arguments: args, callId },
    })
    return key
  }
  async function tool(...args) {
    const key = request(...args)
    await flush()
    return replies.get(key)
  }
  async function finish(w, status = 'completed') {
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId: w.codex, turn: { id: w.run.turn, status } },
    })
    await flush()
  }
  return { db, c, p, lead, builder, act, finish, request, tool, starts, replies }
}

// Reach review through the coordinator's actual child wait and dispatch path.
async function reviewing(t, prepareWorktree) {
  const f = fixture(t, prepareWorktree)
  const { p, lead, builder, act, finish, tool, starts } = f
  const parent = await act('task', { worker: lead.id, title: 'Coordinate the API review' })
  const original = id()
  const team = await tool('relay_team', {}, 'team')
  assert.equal(JSON.parse(team.contentItems[0].text).newWorkerSlots, 1)
  assert.equal((await tool('relay_delegate', work, original)).success, true)
  const [task, child] = p.tasks
  assert.equal(child.parent, parent)
  await finish(lead)
  assert.equal(task.status, 'waiting')
  await finish(builder)
  assert.equal(child.status, 'completed')
  assert.deepEqual(task.deps, [child.id])
  assert.equal(lead.run.task, parent)
  assert.deepEqual(starts, ['Lead', 'Builder', 'Lead'])

  async function denied(args, callId) {
    const before = starts.length
    const reply = await tool('relay_delegate', args, callId)
    const workers = p.workers.length
    const tasks = p.tasks.length
    assert.deepEqual(
      { success: reply.success, workers, tasks, starts: starts.slice(before) },
      { success: false, workers: 2, tasks: 2, starts: [] },
    )
    assert.match(reply.contentItems[0].text, /delegat|review/i)
  }
  return { ...f, task, child, original, denied }
}

test('automatic review cannot repeat a completed child assignment', async (t) => {
  const { denied, lead, finish, task } = await reviewing(t)
  await denied(work)
  await finish(lead)
  assert.equal(task.status, 'completed')
})

test('automatic review cannot replay a successful delegation from the first turn', async (t) => {
  const { denied, original } = await reviewing(t)
  await denied(work, original)
})

test('automatic review cannot create a new worker even with spare capacity', async (t) => {
  const { denied } = await reviewing(t)
  await denied({ ...work, to: 'New reviewer', role: 'Reviewer' })
})

test('relay_team reports no available worker slots during automatic review', async (t) => {
  const { tool } = await reviewing(t)
  const reply = await tool('relay_team', {}, 'team')
  assert.equal(reply.success, true)
  assert.equal(JSON.parse(reply.contentItems[0].text).newWorkerSlots, 0)
})

test('interrupting and resuming the same review does not renew delegation authority', async (t) => {
  const { act, c, p, lead, finish, task, denied } = await reviewing(t)
  const turn = lead.run.turn
  await act('interrupt', { worker: lead.id, expectedTurnId: turn })
  await finish(lead, 'interrupted')
  assert.equal(task.status, 'interrupted')
  await act('resume', { id: task.id })
  assert.equal(lead.run.task, task.id)
  assert.notEqual(lead.run.turn, turn)
  const prompt = c.context(p, lead, task)
  assert.match(prompt, /Delegation is disabled/)
  assert.doesNotMatch(prompt, /can delegate scoped tasks/)
  await denied({ ...work, goal: 'Another pass' })
})

test('a new assignment with the previous child as an ordinary prerequisite can delegate', async (t) => {
  const { act, lead, finish, task, child, tool, starts, p } = await reviewing(t)
  await finish(lead)
  assert.equal(task.status, 'completed')
  const next = await act('task', { worker: lead.id, title: 'Review another change', deps: [child.id] })
  assert.equal(lead.run.task, next)
  assert.equal((await tool('relay_delegate', work)).success, true)
  assert.equal(p.tasks.at(-1).parent, next)
  assert.deepEqual(starts, ['Lead', 'Builder', 'Lead', 'Lead', 'Builder'])
})

test('recovering a saved review preserves its authority after restart', async (t) => {
  const { db, task, original } = await reviewing(t)
  const f = fixture(t, undefined, db.load()[0])
  assert.equal(f.p.tasks[0].status, 'interrupted')
  await f.act('resume', { id: task.id })
  assert.equal((await f.tool('relay_delegate', work, original)).success, false)
  assert.equal((await f.tool('relay_delegate', work)).success, false)
  assert.equal(f.p.tasks.length, 2)
})

test('a cancelled child is still reviewed without a replacement delegation', async (t) => {
  const { p, act, lead, builder, finish, tool } = fixture(t)
  const parent = await act('task', { worker: lead.id, title: 'Coordinate work' })
  assert.equal((await tool('relay_delegate', work)).success, true)
  await finish(lead)
  await act('cancel', { id: p.tasks[1].id })
  await finish(builder, 'interrupted')
  assert.equal(p.tasks[1].status, 'cancelled')
  assert.equal(lead.run.task, parent)
  assert.equal((await tool('relay_delegate', work)).success, false)
  assert.equal(p.tasks.length, 2)
})

const extra = { ...work, to: 'Third', role: 'Reviewer' }
const checkout = { cwd: '/fixture/third', branch: 'test/third' }

function assertLocalWarning({ db, c, p, lead, replies }) {
  const warnings = db.history(p).filter((e) => e.kind === 'warning' && e.detail === checkout.cwd)
  assert.equal(warnings.length, 1)
  const [warning] = warnings
  assert.match(warning.text, /unassigned/i)
  assert.ok(warning.text.includes(checkout.branch))
  assert.equal(warning.worker, null)
  assert.equal(warning.ref, undefined)
  assert.ok(p.events.some((e) => e.id === warning.id))
  const outgoing = JSON.stringify([
    ...replies.values(),
    p.messages,
    p.workers,
    p.notes,
    c.context(p, lead, p.tasks[0]),
  ])
  assert.ok(!outgoing.includes(checkout.cwd))
  assert.ok(!outgoing.includes(checkout.branch))
}

test('review cannot even begin an isolated checkout', async (t) => {
  let prepared = 0
  const f = await reviewing(t, async () => {
    prepared++
    return checkout
  })
  f.p.isolated = true
  await f.denied(extra)
  assert.equal(prepared, 0)
  assert.ok(!f.p.events.some((e) => e.kind === 'warning' && e.detail === checkout.cwd))
})

test('a stopped turn cannot register a worker after preparing a checkout', async (t) => {
  const gate = Promise.withResolvers()
  const f = fixture(t, () => gate.promise)
  const { p, act, lead, c, request, replies } = f
  p.isolated = true
  await act('task', { worker: lead.id, title: 'Coordinate work' })
  const key = request('relay_delegate', extra)
  assert.equal(c.slots(p), 0)
  await act('interrupt', { worker: lead.id, expectedTurnId: lead.run.turn })
  gate.resolve(checkout)
  await flush()
  assert.equal(replies.get(key).success, false)
  assert.equal(p.workers.length, 2)
  assert.equal(p.tasks.length, 1)
  assert.equal(c.slots(p), 1)
  assertLocalWarning(f)
})

test('revoking the last worker slot while a checkout is pending prevents registration', async (t) => {
  const gate = Promise.withResolvers()
  const f = fixture(t, () => gate.promise)
  const { p, act, lead, request, replies } = f
  p.isolated = true
  await act('task', { worker: lead.id, title: 'Coordinate work' })
  const key = request('relay_delegate', extra)
  await act('limits', { workerLimit: 0 })
  gate.resolve(checkout)
  await flush()
  assert.equal(replies.get(key).success, false)
  assert.equal(p.workers.length, 2)
  assert.equal(p.tasks.length, 1)
  assertLocalWarning(f)
})

test('a late checkout and its call ID cannot cross into automatic review', async (t) => {
  const gate = Promise.withResolvers()
  const f = fixture(t, () => gate.promise)
  const { p, act, lead, builder, c, request, replies, tool, finish } = f
  p.isolated = true
  await act('task', { worker: lead.id, title: 'Coordinate work' })
  assert.equal((await tool('relay_delegate', work)).success, true)
  request('relay_delegate', extra, 'late')
  assert.equal(c.slots(p), 0)
  await finish(lead)
  await finish(builder)
  const retry = request('relay_delegate', extra, 'late')
  await flush()
  const result = replies.get(retry)
  gate.resolve(checkout)
  await flush()
  assert.equal(p.workers.length, 2)
  assert.equal(p.tasks.length, 2)
  assert.equal(c.slots(p), 1)
  assert.equal(result?.success, false)
  assertLocalWarning(f)
})

test('an authorized isolated delegation may use the last slot exactly once', async (t) => {
  const gate = Promise.withResolvers()
  const { p, act, lead, c, request, replies } = fixture(t, () => gate.promise)
  p.isolated = true
  await act('task', { worker: lead.id, title: 'Coordinate work' })
  const calls = [request('relay_delegate', extra, 'once'), request('relay_delegate', extra, 'once')]
  gate.resolve(checkout)
  await flush()
  assert.deepEqual(
    calls.map((key) => replies.get(key)?.success),
    [true, true],
  )
  assert.equal(p.workers.length, 3)
  assert.ok(!p.events.some((e) => e.kind === 'warning' && e.detail === checkout.cwd))
  assert.equal(p.tasks.length, 2)
  assert.equal(c.slots(p), 0)
})

test('imported final-line delegation works initially and fails closed on child review', async (t) => {
  const { c, p, act, lead, builder, finish, tool } = fixture(t)
  lead.imported = true
  const invoke = (args) => {
    lead.run.output =
      'RELAY_' + lead.run.key + ' ' + JSON.stringify({ tool: 'relay_delegate', arguments: args })
    return finish(lead)
  }
  await act('task', { worker: lead.id, title: 'Coordinate work' })
  await invoke(work)
  assert.equal(p.tasks.length, 2)
  await finish(builder)
  assert.doesNotMatch(c.context(p, lead, p.tasks[0]), /relay_delegate/)
  await invoke(extra)
  assert.equal(p.workers.length, 2)
  assert.equal(p.tasks.length, 2)
  assert.equal(p.tasks[0].status, 'failed')
  const failure = p.issues.find((i) => i.kind === 'failed' && !i.closed)
  await act('resolve', { id: failure.id, answer: 'Resume' })
  assert.equal((await tool('relay_delegate', work)).success, false)
  await invoke(work)
  assert.equal(p.tasks.length, 2)
  assert.equal(p.tasks[0].status, 'failed')
})

test('an interrupted initial assignment keeps its delegation receipt until review', async (t) => {
  const { p, act, lead, builder, finish, tool } = fixture(t)
  const parent = await act('task', { worker: lead.id, title: 'Coordinate work' })
  const first = await tool('relay_delegate', work, 'original')
  assert.equal(first.success, true)
  await finish(lead, 'failed')
  await finish(builder)
  await act('resume', { id: parent })
  assert.deepEqual(await tool('relay_delegate', work, 'original'), first)
  assert.equal(p.tasks.length, 2)
  await finish(lead)
  assert.equal((await tool('relay_delegate', work, 'original')).success, false)
})

test('a developer can explicitly add work while the lead reviews its children', async (t) => {
  const { p, act, builder, task, tool } = await reviewing(t)
  const next = await act('task', { worker: builder.id, parent: task.id, title: 'User follow-up' })
  assert.equal(p.tasks.at(-1).id, next)
  assert.equal(p.tasks.at(-1).parent, task.id)
  assert.equal((await tool('relay_delegate', work)).success, false)
  assert.equal(p.tasks.length, 3)
})

test('an imported final line cannot make a new delegation after a stop was requested', async (t) => {
  const { act, lead, p, starts, finish } = fixture(t)
  lead.imported = true
  const parent = await act('task', { worker: lead.id, title: 'Coordinate' })
  const turn = lead.run.turn
  lead.run.output =
    'RELAY_' + lead.run.key + ' ' + JSON.stringify({ tool: 'relay_delegate', arguments: extra })
  await act('cancel', { id: parent, expectedTurnId: turn })
  await finish(lead)
  assert.deepEqual(starts, ['Lead'])
  assert.equal(p.workers.length, 2)
  assert.equal(p.tasks.length, 1)
  assert.equal(p.tasks[0].status, 'completed')
})

test('renaming a peer cannot silently orphan an isolated checkout during delegation', async (t) => {
  const gate = Promise.withResolvers()
  const f = fixture(t, () => gate.promise)
  const { act, lead, builder, p, request, replies } = f
  p.isolated = true
  await act('task', { worker: lead.id, title: 'Coordinate' })
  const key = request('relay_delegate', extra)
  await act('editWorker', { id: builder.id, name: extra.to, role: 'Builder' })
  gate.resolve(checkout)
  await flush()
  assert.equal(replies.get(key)?.success, false)
  assert.equal(p.workers.length, 2)
  assert.equal(p.tasks.length, 1)
  assertLocalWarning(f)
})

test('a resolved outstanding tool request loses its authority before checkout registration', async (t) => {
  const gate = Promise.withResolvers()
  const f = fixture(t, () => gate.promise)
  const { c, act, lead, p, request, replies } = f
  p.isolated = true
  await act('task', { worker: lead.id, title: 'Coordinate' })
  const key = request('relay_delegate', extra)
  c.client.emit('event', {
    method: 'serverRequest/resolved',
    params: { threadId: lead.codex, requestId: key },
  })
  gate.resolve(checkout)
  await flush()
  assert.equal(replies.has(key), false)
  assert.equal(p.workers.length, 2)
  assert.equal(p.tasks.length, 1)
  assertLocalWarning(f)
})

test('a failure writing the child task does not register an orphan worker or leave an executable child', async (t) => {
  const f = fixture(t, async () => checkout)
  const { db, act, lead, p, tool } = f
  p.isolated = true
  await act('task', { worker: lead.id, title: 'Coordinate' })
  db.db
    .exec(`CREATE TRIGGER fail BEFORE INSERT ON history WHEN json_extract(new.event, '$.text') LIKE 'Assigned %'
    BEGIN SELECT RAISE(ABORT, 'Assignment write failed'); END`)
  const result = await tool('relay_delegate', extra)
  assert.equal(result.success, false)
  assert.deepEqual([p.workers.length, p.tasks.length, db.load()[0].workers.length], [2, 1, 2])
  assertLocalWarning(f)
})

test('a second live request can finish a shared preparation while stale or changed calls cannot', async (t) => {
  const gate = Promise.withResolvers()
  let prepared = 0
  const { c, act, lead, p, request, replies, tool } = fixture(t, () => {
    prepared++
    return gate.promise
  })
  p.isolated = true
  await act('task', { worker: lead.id, title: 'Coordinate' })
  const first = request('relay_delegate', extra, 'same')
  const second = request('relay_delegate', extra, 'same')
  const changed = { ...extra, goal: 'Another goal' }
  assert.equal((await tool('relay_delegate', changed, 'same')).success, false)
  c.client.emit('event', {
    method: 'serverRequest/resolved',
    params: { threadId: lead.codex, requestId: first },
  })
  gate.resolve(checkout)
  await flush()
  assert.equal(replies.has(first), false)
  assert.equal(replies.get(second).success, true)
  assert.equal((await tool('relay_delegate', changed, 'same')).success, false)
  assert.deepEqual(await tool('relay_delegate', extra, 'same'), replies.get(second))
  assert.equal(prepared, 1)
  assert.equal(p.workers.length, 3)
  assert.equal(p.tasks.length, 2)
})

test('a saved child and its tool response survive a crash before the first dispatch', async (t) => {
  const f = fixture(t)
  const parent = await f.act('task', { worker: f.lead.id, title: 'Coordinate' })
  f.c.changed = () => {
    throw new Error('Lost notification after commit')
  }
  const response = await f.tool('relay_delegate', extra, 'durable')
  assert.equal(response.success, true)
  assert.deepEqual(f.starts, ['Lead'])
  const recovered = fixture(t, undefined, f.db.load()[0])
  await recovered.act('resume', { id: parent })
  assert.deepEqual(await recovered.tool('relay_delegate', extra, 'durable'), response)
  assert.equal(recovered.p.tasks.length, 2)
  assert.equal(recovered.p.workers.length, 3)
  assert.equal(recovered.p.tasks[1].attempts.length, 1)
  assert.deepEqual(recovered.starts, ['Lead', 'Third'])
})

test('a legacy receipt can confirm the original child, never an unrelated assignment or tool', async (t) => {
  const f = fixture(t)
  await f.act('task', { worker: f.lead.id, title: 'Coordinate' })
  const first = await f.tool('relay_delegate', work, 'before-upgrade')
  const key = 'tool:' + f.lead.id + ':legacy'
  f.p.calls[key] = first
  assert.deepEqual(await f.tool('relay_delegate', work, 'legacy'), first)
  assert.equal((await f.tool('relay_delegate', extra, 'legacy')).success, false)
  f.p.calls[key] = await f.tool('relay_note', { text: 'Routine finding' })
  assert.equal((await f.tool('relay_delegate', work, 'legacy')).success, false)
  assert.equal(f.p.tasks.length, 2)
  assert.equal(f.p.workers.length, 2)
})

test('a fresh delegation cannot guess between conflicting active worker names', async (t) => {
  const { p, lead, act, tool } = fixture(t)
  await act('task', { worker: lead.id, title: 'Coordinate' })
  p.workers.push({ id: 'other', name: 'builder', role: 'Developer', chat: [] })
  assert.equal((await tool('relay_delegate', work)).success, false)
  assert.equal(p.tasks.length, 1)
})

test('a message turn cannot offer the lead worker slots outside an assignment', async (t) => {
  const { c, p, lead } = fixture(t)
  lead.run = { key: id(), turn: id(), delivery: id() }
  assert.equal(c.agent(p, lead, 'relay_team', {}).newWorkerSlots, 0)
  assert.throws(() => c.agent(p, lead, 'relay_delegate', work), /during an assignment/)
})

function receiveDelegation(act, { id, name, role, lead }, enabled) {
  return act('editWorker', {
    id,
    name,
    role,
    lead,
    receiveDelegation: enabled,
    expectedReceiveDelegation: !enabled,
  })
}

test('a lead sees a changed choice and cannot recreate an opted-out worker by varying case', async (t) => {
  const { c, p, lead, builder, act, starts, tool } = fixture(t)
  await receiveDelegation(act, lead, false)
  await act('task', { worker: lead.id, title: 'Coordinate' })
  const roster = async () => JSON.parse((await tool('relay_team', {}, 'team')).contentItems[0].text)
  assert.equal((await roster()).team[1].receiveDelegation, true)
  await receiveDelegation(act, builder, false)
  const { team, newWorkerSlots } = await roster()
  assert.equal(newWorkerSlots, 1)
  assert.equal(team[1].receiveDelegation, false)
  const instructions = c.context(p, lead, p.tasks[0])
  assert.ok(instructions.includes(JSON.stringify(team)))
  assert.match(instructions, /receiveDelegation set to true/)
  const args = { ...work, to: '  bUiLDeR  ', role: 'Developer' }
  const denied = await tool('relay_delegate', args)
  assert.equal(denied.success, false)
  assert.match(denied.contentItems[0].text, /delegat|assignment/i)
  assert.equal(p.workers.length, 2)
  assert.equal(p.tasks.length, 1)
  assert.deepEqual(starts, ['Lead'])
  await receiveDelegation(act, builder, true)
  assert.equal((await tool('relay_delegate', args)).success, true)
  assert.equal(p.tasks[1].worker, builder.id)
  assert.deepEqual(starts, ['Lead', 'Builder'])
})

test('opting out preserves queued assignments and their receipts without authorizing more', async (t) => {
  const { p, lead, builder, act, starts, tool } = fixture(t)
  await act('pauseWorker', { worker: builder.id, paused: true, expectedRevision: 0 })
  await act('task', { worker: lead.id, title: 'Coordinate' })
  const receipt = await tool('relay_delegate', work, 'accepted')
  assert.equal(receipt.success, true)
  assert.equal(p.tasks[1].status, 'queued')
  const child = structuredClone(p.tasks[1])
  await receiveDelegation(act, builder, false)
  assert.deepEqual(await tool('relay_delegate', work, 'accepted'), receipt)
  assert.equal((await tool('relay_delegate', { ...work, goal: 'Additional work' })).success, false)
  assert.deepEqual(p.tasks.slice(1), [child])
  assert.deepEqual(starts, ['Lead'])
  await act('pauseWorker', { worker: builder.id, paused: false, expectedRevision: 1 })
  assert.equal(builder.run.task, child.id)
  assert.deepEqual(starts, ['Lead', 'Builder'])
})

test('an imported lead’s final action checks the recipient again at delivery', async (t) => {
  const { p, lead, builder, act, finish, starts } = fixture(t)
  lead.imported = true
  await act('task', { worker: lead.id, title: 'Coordinate' })
  lead.run.output =
    'RELAY_' + lead.run.key + ' ' + JSON.stringify({ tool: 'relay_delegate', arguments: work })
  await receiveDelegation(act, builder, false)
  await finish(lead)
  assert.deepEqual(starts, ['Lead'])
  assert.equal(p.tasks.length, 1)
  assert.equal(p.tasks[0].status, 'failed')
  assert.match(p.issues[0].reason, /delegat|assignment/i)
})

test('opt-out allows direct work, messages, developer-assigned children and manual missions', async (t) => {
  const { p, lead, builder, act, finish, starts } = fixture(t)
  await receiveDelegation(act, builder, false)
  const direct = await act('task', { worker: builder.id, title: 'Direct request' })
  assert.equal(builder.run.task, direct)
  await finish(builder)
  const message = await act('message', { to: builder.id, text: 'Project update', kind: 'message' })
  assert.equal(p.messages.find((m) => m.id === message).state, 'received')
  await finish(builder)
  const parent = await act('task', { worker: lead.id, title: 'Lead work' })
  const child = await act('task', { worker: builder.id, parent, title: 'Manual child' })
  assert.equal(builder.run.task, child)
  await finish(builder)
  const missionId = id()
  await act('launchMission', {
    missionId,
    goal: 'Manual mission',
    steps: [{ id: 'step', worker: builder.id, title: 'Manual stage', deps: [] }],
  })
  assert.equal(p.tasks.find((t) => t.id === builder.run.task).mission, missionId)
  assert.deepEqual(starts, ['Builder', 'Builder', 'Lead', 'Builder', 'Builder'])
})

test('a buffered lead request respects an opt-out before turn confirmation', async (t) => {
  const { c, p, builder, lead, act, replies } = fixture(t)
  const gate = Promise.withResolvers()
  const turn = { id: id() }
  const rpc = c.client.rpc
  c.client.rpc = (method, data) =>
    method === 'turn/start' && data.threadId === lead.codex ? gate.promise : rpc(method, data)
  await act('task', { worker: lead.id, title: 'Coordinate' })
  const request = id()
  c.client.emit('request', {
    id: request,
    method: 'item/tool/call',
    params: {
      threadId: lead.codex,
      turnId: turn.id,
      callId: id(),
      tool: 'relay_delegate',
      arguments: work,
    },
  })
  assert.equal(replies.has(request), false)
  await receiveDelegation(act, builder, false)
  gate.resolve({ turn })
  await flush()
  assert.equal(replies.get(request).success, false)
  assert.match(replies.get(request).contentItems[0].text, /assignments from the lead/)
  assert.equal(p.tasks.length, 1)
})
