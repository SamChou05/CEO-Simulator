import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const assignment = { worker: 'lead', title: 'Plan the API update', planOnly: true }
const newLead = { id: 'api', name: 'Bo', role: 'Developer', lead: true, expectedLeadId: 'lead' }
const baseline = {
  sandbox: {
    type: 'workspaceWrite',
    writableRoots: [],
    networkAccess: false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  },
  approvalPolicy: 'on-request',
  approvalsReviewer: 'user',
}
const draft = {
  goal: 'Update the API',
  steps: [
    {
      id: 'design',
      worker: 'lead',
      title: 'Design the API',
      context: 'Keep existing clients working',
      expected: 'Document migration steps',
      files: 'docs/api.md',
      deps: [],
      codeDeps: [],
      review: true,
    },
    {
      id: 'build',
      worker: 'api',
      title: 'Update the handler',
      context: '',
      expected: 'Existing tests pass',
      files: 'api.js',
      deps: ['design'],
      codeDeps: [],
      review: false,
    },
  ],
}

// Exercise the real action, event, request, usage and SQLite recovery paths.
// Only thread binding, checkout observation and the transport are synthetic.
function fixture(
  t,
  {
    policy = baseline,
    messages = [],
    imported = false,
    beforeAck,
    interrupt,
    observeCheckout = () => ({ branch: 'main', dirty: false }),
  } = {},
) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Planning', '/fixture', 'main')
  project.messages = messages
  project.workers = [
    { id: 'lead', name: 'Ada', role: 'Architect', lead: true, chat: [], imported },
    { id: 'api', name: 'Bo', role: 'Developer', chat: [] },
  ]
  if (imported) project.workers[0].codex = 'lead'
  db.save(project)
  const starts = []
  const steers = []
  const interrupts = []
  const responses = new Map()
  let c, client
  function restart() {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.answer = (key, result) => responses.set(key, { result })
    client.send = (packet) => responses.set(packet.id, packet)
    client.rpc = async (method, params) => {
      if (method === 'turn/steer') steers.push(params)
      if (method === 'turn/interrupt') {
        interrupts.push(params)
        return interrupt?.()
      }
      if (method !== 'turn/start') return {}
      starts.push(params)
      const turn = { id: id() }
      beforeAck?.(event, turn.id)
      return { turn }
    }
    c = new Coordinator(db, client, undefined, { observeCheckout })
    c.bind = async (_, w) => {
      if (c.loaded.has(w.codex)) return
      w.codex = w.id
      c.planning.capture(w.codex, { thread: { id: w.codex }, ...structuredClone(policy) })
      c.loaded.add(w.codex)
    }
    client.emit('ready')
  }
  restart()
  const act = async (type, data) => {
    const result = await c.action({ type, key: id(), project: project.id, ...data })
    await flush()
    return result
  }
  const view = () => c.snapshot().projects[0]
  const turn = () => view().workers[0].run.turn
  const request = async (method, data, turnId = turn()) => {
    const key = id()
    client.emit('request', { id: key, method, params: { threadId: 'lead', turnId, ...data } })
    await flush()
    assert.ok(responses.has(key), method + ' was left unanswered')
    return responses.get(key)
  }
  const tool = (tool, args) => request('item/tool/call', { callId: id(), tool, arguments: args })
  const event = (method, data) => client.emit('event', { method, params: { threadId: 'lead', ...data } })
  const output = (text, turnId = turn(), phase = 'final_answer') =>
    event('item/completed', { turnId, item: { id: id(), type: 'agentMessage', phase, text } })
  const finish = async (text = JSON.stringify(draft), turnId = turn(), phase) => {
    output(text, turnId, phase)
    event('turn/completed', { turn: { id: turnId, status: 'completed' } })
    await flush()
  }
  return { act, view, turn, request, tool, event, output, finish, restart, starts, steers, interrupts }
}

function readOnly(start) {
  assert.ok(start, 'Expected a planning turn')
  assert.equal(start.threadId, 'lead')
  assert.equal(start.approvalPolicy, 'never')
  assert.equal(start.sandboxPolicy.type, 'readOnly')
  assert.equal(start.sandboxPolicy.networkAccess, false)
  assert.equal(start.outputSchema.additionalProperties, false)
  assert.deepEqual(start.outputSchema.required.toSorted(), ['goal', 'specialist', 'steps'])
  assert.deepEqual(
    start.outputSchema.properties.steps.items.required.toSorted(),
    Object.keys(draft.steps[0]).sort(),
  )
}

function pending(f) {
  const p = f.view()
  assert.equal(f.starts.length, 1)
  assert.equal(p.tasks.length, 1)
  assert.equal(p.missions?.length ?? 0, 0)
  assert.ok(!p.workers.some((w) => w.run))
  const [task] = p.tasks
  assert.equal(task.planOnly, true)
  assert.equal(task.status, 'blocked')
  const proposal = task.proposal
  assert.ok(proposal.id && proposal.at > 0)
  assert.equal(proposal.worker, task.worker)
  assert.equal(proposal.attempt, f.starts[0].clientUserMessageId)
  assert.equal(proposal.attempt, task.attempts[0].id)
  assert.deepEqual({ goal: proposal.goal, steps: proposal.steps }, draft)
  assert.deepEqual(
    p.issues.filter((i) => !i.closed).map((i) => [i.kind, i.task, i.proposalId]),
    [['review', task.id, proposal.id]],
  )
  assert.equal(p.usage.roots[0].total, 1)
  return { task: task.id, id: proposal.id }
}

test('planning allows team inspection and denies every Relay mutation and provider elevation', async (t) => {
  const note = {
    id: 'note',
    from: 'api',
    to: 'lead',
    kind: 'message',
    text: 'Context',
    at: 1,
    state: 'received',
  }
  const f = fixture(t, { messages: [note] })
  await assert.rejects(f.act('task', { ...assignment, worker: 'api' }))
  const task = await f.act('task', assignment)
  readOnly(f.starts[0])
  const team = await f.tool('relay_team', {})
  assert.equal(team.result.success, true)
  assert.deepEqual(
    JSON.parse(team.result.contentItems[0].text).team.map((w) => [w.id, w.name]),
    [
      ['lead', 'Ada'],
      ['api', 'Bo'],
    ],
  )
  for (const [name, args] of [
    ['relay_delegate', { to: 'Bo', goal: 'Start early', context: '', expected: 'Done' }],
    ['relay_send', { to: 'Bo', kind: 'message', text: 'Start early' }],
    ['relay_ack', { id: note.id, result: 'Acknowledged' }],
    ['relay_note', { text: 'Unreviewed finding' }],
    ['relay_decide', { question: 'Proceed?', reason: 'Planning' }],
  ]) {
    const reply = await f.tool(name, args)
    assert.ok(reply.error || reply.result?.success === false, name)
  }
  await assert.rejects(f.act('task', { parent: task, worker: 'api', title: 'Start early' }))
  for (const [kind, data] of [
    ['commandExecution', { command: 'npm test' }],
    ['permissions', { permissions: { network: { enabled: true } } }],
  ]) {
    const reply = await f.request('item/' + kind + '/requestApproval', { itemId: id(), ...data })
    if (reply.error) continue
    if (kind === 'permissions') assert.deepEqual(reply.result.permissions, {})
    else assert.ok(['decline', 'cancel'].includes(reply.result.decision))
  }
  const input = await f.request('item/tool/requestUserInput', {
    questions: [{ id: 'scope', question: 'Can I expand scope?', header: 'Scope' }],
  })
  assert.ok(input.error)
  assert.deepEqual(f.view().issues, [])
  assert.deepEqual(f.view().messages, [note])
  assert.deepEqual(f.view().notes, [])
  await f.finish()
  pending(f)
})

test('an unknown thread policy stops planning before any turn or charge', async (t) => {
  const f = fixture(t, { policy: {} })
  await f.act('task', assignment)
  assert.equal(f.starts.length, 0)
  assert.deepEqual(f.view().usage.roots, [])
  assert.equal(f.view().tasks[0].status, 'failed')
  assert.equal(f.view().tasks[0].proposal, undefined)
  assert.match(f.view().issues[0].reason, /policy|policies|sandbox|approval/i)
})

test('a proposed file change cannot claim another worker’s scope or send overlap warnings', async (t) => {
  const f = fixture(t)
  await f.act('task', { worker: 'api', title: 'Existing work', files: 'api.js' })
  const task = await f.act('task', assignment)
  const item = { id: id(), type: 'fileChange', changes: [{ path: '/fixture/api.js', diff: '+draft' }] }
  f.event('item/started', { turnId: f.turn(), item })
  const reply = await f.request('item/fileChange/requestApproval', { itemId: item.id, grantRoot: '/fixture' })
  assert.ok(reply.error || ['decline', 'cancel'].includes(reply.result.decision))
  assert.equal(f.view().tasks.find((t) => t.id === task).files, '')
  assert.deepEqual(f.view().messages, [])
  assert.deepEqual(f.steers, [])
})

test('a queued planning task cannot move to a non-lead or turn into normal work after a lead change', async (t) => {
  const f = fixture(t)
  await f.act('pause', { paused: true })
  const task = await f.act('task', assignment)
  await assert.rejects(f.act('reassign', { id: task, worker: 'api' }))
  await assert.rejects(f.act('editTask', { id: task, worker: 'api', title: 'Start writing code' }))
  await assert.rejects(f.act('editTask', { id: task, ...assignment, planOnly: false }))
  await f.act('editWorker', newLead)
  f.restart()
  await f.act('pause', { paused: false })
  const p = f.view()
  assert.equal(p.workers[0].lead, false)
  assert.equal(p.tasks[0].planOnly, true)
  assert.equal(p.tasks[0].worker, 'lead')
  assert.equal(p.tasks[0].status, 'failed')
  assert.match(p.issues[0].reason, /lead/i)
  assert.equal(f.starts.length, 0)
  assert.deepEqual(p.usage.roots, [])
})

test('ordinary work restores the loaded thread policy and receives deferred findings skipped by planning', async (t) => {
  const f = fixture(t)
  await f.act('message', { from: 'api', to: 'lead', kind: 'message', text: 'Use version 2', defer: true })
  await f.act('task', assignment)
  readOnly(f.starts[0])
  await f.finish()
  assert.equal(f.view().messages[0].state, 'sent')
  await f.act('declineProposal', pending(f))
  await f.act('task', { worker: 'lead', title: 'Implement a different change' })
  const ordinary = f.starts[1]
  assert.equal(f.view().messages[0].state, 'received')
  assert.equal(f.view().messages[0].attempt, ordinary.clientUserMessageId)
  assert.equal(ordinary.threadId, f.starts[0].threadId)
  assert.deepEqual(ordinary.sandboxPolicy, baseline.sandbox)
  assert.equal(ordinary.approvalPolicy, baseline.approvalPolicy)
  assert.equal(ordinary.approvalsReviewer, baseline.approvalsReviewer)
  assert.equal(ordinary.outputSchema, undefined)
  const delegated = await f.tool('relay_delegate', {
    to: 'Bo',
    goal: 'Update tests',
    context: '',
    expected: 'Pass',
  })
  assert.equal(delegated.result.success, true)
  assert.deepEqual(
    f.starts.map((s) => s.threadId),
    ['lead', 'lead', 'api'],
  )
})

test('one durable proposal survives restart and only its explicit launch releases normal work', async (t) => {
  const f = fixture(t)
  const request = { ...assignment, key: id() }
  await Promise.all([f.act('task', request), f.act('task', request)])
  const turn = f.turn()
  await f.finish()
  const proposal = pending(f)
  const review = f.view().issues[0].id
  f.restart()
  await f.finish('Late output', turn)
  assert.deepEqual(pending(f), proposal)
  await assert.rejects(f.act('resolve', { id: review, answer: 'Accept result' }))
  await assert.rejects(f.act('resolve', { id: review, answer: 'Try again', revise: true }))
  await assert.rejects(f.act('reassign', { id: proposal.task, worker: 'api' }))
  assert.deepEqual(pending(f), proposal)

  const launch = { ...draft, missionId: 'api-release', proposal, key: id() }
  await Promise.all([f.act('launchMission', launch), f.act('launchMission', launch)])
  await f.act('launchMission', { ...launch, key: id() })
  await assert.rejects(f.act('launchMission', { ...launch, key: id(), missionId: 'other' }))
  await assert.rejects(f.act('declineProposal', proposal))
  const p = f.view()
  assert.equal(p.missions.length, 1)
  assert.deepEqual(p.missions[0].proposal, proposal)
  assert.deepEqual(
    p.tasks.map((t) => t.status),
    ['completed', 'working', 'waiting'],
  )
  assert.equal(p.tasks[0].proposal.mission, launch.missionId)
  assert.equal(f.starts.length, 2)
  assert.equal(f.starts[1].threadId, 'lead')
  assert.equal(f.starts[1].outputSchema, undefined)
  assert.notEqual(f.starts[1].sandboxPolicy?.type, 'readOnly')
  const late = await f.request('item/commandExecution/requestApproval', { command: 'npm test' }, turn)
  assert.ok(late.error)
  assert.ok(p.issues.find((i) => i.id === review).closed)
  assert.ok(!f.view().issues.some((i) => !i.closed))
  assert.equal((await f.tool('relay_note', { text: 'Reviewed design' })).result.success, true)
})

test('decline consumes the exact review once and cannot release a mission after restart', async (t) => {
  const f = fixture(t)
  await f.act('task', assignment)
  await f.finish()
  const proposal = pending(f)
  await assert.rejects(f.act('declineProposal', { ...proposal, id: id() }))
  // Even a valid replacement lead cannot take over a proposal awaiting review.
  await f.act('editWorker', newLead)
  await assert.rejects(f.act('reassign', { id: proposal.task, worker: newLead.id }))
  assert.deepEqual(pending(f), proposal)
  const decline = { ...proposal, key: id() }
  await Promise.all([f.act('declineProposal', decline), f.act('declineProposal', decline)])
  f.restart()
  await f.act('declineProposal', decline)
  await assert.rejects(f.act('launchMission', { ...draft, proposal, missionId: 'late' }))
  const p = f.view()
  assert.equal(p.tasks[0].status, 'cancelled')
  assert.ok(p.tasks[0].proposal.declinedAt)
  assert.ok(p.issues.every((i) => i.closed))
  assert.equal(p.missions?.length ?? 0, 0)
  assert.equal(f.starts.length, 1)
})

test('invalid output fails without scheduling, and retry preserves planning and the original policy', async (t) => {
  const policy = structuredClone(baseline)
  const f = fixture(t, { policy })
  const task = await f.act('task', assignment)
  await f.finish(JSON.stringify({ ...draft, turnLimit: 99 }))
  const p = f.view()
  assert.equal(p.tasks.length, 1)
  assert.equal(p.tasks[0].status, 'failed')
  assert.equal(p.tasks[0].proposal, undefined)
  assert.deepEqual(
    p.issues.filter((i) => !i.closed).map((i) => i.kind),
    ['failed'],
  )
  assert.equal(f.starts.length, 1)
  // A resume on the same connection can echo the failed turn's overrides.
  policy.sandbox = f.starts[0].sandboxPolicy
  policy.approvalPolicy = f.starts[0].approvalPolicy
  await f.act('resume', { id: task })
  readOnly(f.starts[1])
  await f.finish()
  const proposal = f.view().tasks[0].proposal
  assert.equal(proposal.attempt, f.starts[1].clientUserMessageId)
  assert.equal(f.starts.length, 2)
  await f.act('declineProposal', { task, id: proposal.id })
  await f.act('task', { worker: 'lead', title: 'Resume ordinary work' })
  assert.deepEqual(f.starts[2].sandboxPolicy, baseline.sandbox)
  assert.equal(f.starts[2].approvalPolicy, baseline.approvalPolicy)
})

test('commentary containing a valid draft cannot substitute for a final answer', async (t) => {
  const f = fixture(t)
  await f.act('task', assignment)
  await f.finish(JSON.stringify(draft), f.turn(), 'commentary')
  assert.equal(f.view().tasks[0].status, 'failed')
  assert.equal(f.view().tasks[0].proposal, undefined)
  assert.equal(f.starts.length, 1)
})

test('imported threads cannot use the final Relay action fallback to bypass planning', async (t) => {
  const f = fixture(t, { imported: true })
  await f.act('task', assignment)
  const [start] = f.starts
  readOnly(start)
  const command = {
    tool: 'relay_delegate',
    arguments: { to: 'Bo', goal: 'Skip review', context: '', expected: 'Done' },
  }
  await f.finish('RELAY_' + start.clientUserMessageId + ' ' + JSON.stringify(command))
  assert.equal(f.view().tasks.length, 1)
  assert.equal(f.view().tasks[0].status, 'failed')
  assert.equal(f.view().tasks[0].proposal, undefined)
  assert.equal(f.starts.length, 1)
})

test('a crash after draft text requires explicit recovery and ignores the old completion', async (t) => {
  const f = fixture(t)
  const task = await f.act('task', assignment)
  const old = f.turn()
  f.output(JSON.stringify(draft))
  f.restart()
  assert.equal(f.view().tasks[0].status, 'interrupted')
  assert.equal(f.view().tasks[0].proposal, undefined)
  await f.act('resume', { id: task })
  readOnly(f.starts[1])
  await f.finish(JSON.stringify(draft), old)
  assert.equal(f.view().tasks[0].status, 'working')
  assert.equal(f.view().tasks[0].proposal, undefined)
  await f.finish(JSON.stringify({ ...draft, goal: 'Updated plan' }))
  const p = f.view()
  assert.equal(p.tasks[0].proposal.goal, 'Updated plan')
  assert.equal(p.tasks[0].proposal.attempt, p.tasks[0].attempts[1].id)
  assert.deepEqual(
    p.issues.filter((i) => !i.closed).map((i) => i.kind),
    ['review'],
  )
  assert.equal(f.starts.length, 2)
})

const locked = { sandboxPolicy: { type: 'readOnly', networkAccess: false }, approvalPolicy: 'never' }
const change = (turnId, status = 'completed') => ({
  turnId,
  item: { type: 'fileChange', id: id(), status, changes: [{ path: 'api.js', diff: '+example' }] },
})

function withheld(f, cause, status = 'failed') {
  const p = f.view()
  const [task] = p.tasks
  assert.equal(task.status, status)
  assert.equal(task.proposal, undefined)
  const open = p.issues.filter((i) => !i.closed)
  assert.deepEqual(
    open.map((i) => i.kind),
    [status],
  )
  assert.match(open[0].reason, cause)
  assert.match(open[0].reason, /review the thread and checkout/i)
  assert.equal(task.attempts.at(-1).reason, open[0].reason)
  assert.equal(p.workers[0].run, null)
}

test('an early approval change survives a valid update and completion, then a clean retry starts fresh', async (t) => {
  let first = true
  const f = fixture(t, {
    beforeAck(event) {
      if (!first) return
      first = false
      event('thread/settings/updated', { threadSettings: { ...locked, approvalPolicy: 'on-request' } })
      event('thread/settings/updated', { threadSettings: locked })
    },
  })
  const task = await f.act('task', assignment)
  const turn = f.turn()
  f.event('thread/settings/updated', { threadSettings: locked })
  f.event('item/completed', change(turn))
  assert.deepEqual(f.interrupts, [{ threadId: 'lead', turnId: turn }])
  await f.finish()
  withheld(f, /approval policy/i)
  await f.act('resume', { id: task })
  readOnly(f.starts[1])
  f.event('item/completed', change(turn))
  await f.finish()
  const proposal = f.view().tasks[0].proposal
  assert.equal(proposal.attempt, f.starts[1].clientUserMessageId)
  await f.act('declineProposal', { task, id: proposal.id })
  await f.act('task', { worker: 'lead', title: 'Ordinary work' })
  assert.deepEqual(f.starts[2].sandboxPolicy, baseline.sandbox)
  f.event('thread/settings/updated', {
    threadSettings: { sandboxPolicy: baseline.sandbox, approvalPolicy: baseline.approvalPolicy },
  })
  f.event('item/completed', change(f.turn()))
  await f.finish('Done.')
  assert.equal(f.view().tasks.find((x) => x.id !== task).status, 'completed')
  assert.equal(f.interrupts.length, 1)
})

test('a buffered file change must match the acknowledged planning turn before any completion can publish', async (t) => {
  const f = fixture(t, {
    beforeAck(event, turnId) {
      event('item/completed', {
        turnId,
        item: { id: id(), type: 'agentMessage', phase: 'final_answer', text: JSON.stringify(draft) },
      })
      event('turn/completed', { turn: { id: turnId, status: 'completed' } })
      event('item/completed', change(turnId))
    },
  })
  await f.act('task', assignment)
  withheld(f, /completed file change/i)
  assert.deepEqual(f.interrupts, [])
})

test('other threads, stale turns and proposed or rejected edits leave valid planning intact', async (t) => {
  const f = fixture(t, {
    beforeAck(event) {
      event('item/completed', change(id()))
      event('thread/settings/updated', { threadId: 'api', threadSettings: { approvalPolicy: 'on-request' } })
    },
  })
  await f.act('task', assignment)
  f.event('thread/settings/updated', { turnId: id(), threadSettings: { approvalPolicy: 'on-request' } })
  f.event('thread/settings/updated', { threadSettings: { ...locked, approvalsReviewer: 'auto_review' } })
  f.event('item/started', change(f.turn(), 'inProgress'))
  f.event('item/completed', change(f.turn(), 'declined'))
  f.event('item/completed', change(f.turn(), 'failed'))
  await f.finish()
  pending(f)
  assert.deepEqual(f.interrupts, [])
})

test('a denied guard interrupt keeps the run owned and its network warning survives restart', async (t) => {
  const f = fixture(t, {
    interrupt() {
      throw new Error('Synthetic rejection')
    },
  })
  await f.act('task', assignment)
  const turn = f.turn()
  f.event('thread/settings/updated', {
    threadSettings: { ...locked, sandboxPolicy: { type: 'readOnly', networkAccess: true } },
  })
  await flush()
  f.event('thread/settings/updated', { threadSettings: locked })
  assert.equal(f.turn(), turn)
  assert.ok((await f.tool('relay_team', {})).error)
  await assert.rejects(
    f.act('chat', { worker: 'lead', text: 'Do not continue', expectedTurnId: turn }),
    /network access/i,
  )
  assert.deepEqual(f.steers, [])
  assert.equal(f.interrupts.length, 1)
  f.restart()
  await f.finish(undefined, turn)
  withheld(f, /network access/i, 'interrupted')
})

test('a pre-acknowledgement settings conflict remains visible when the start request fails', async (t) => {
  const f = fixture(t, {
    beforeAck(event) {
      event('thread/settings/updated', { threadSettings: { sandboxPolicy: baseline.sandbox } })
      throw new Error('Synthetic start failure')
    },
  })
  await f.act('task', assignment)
  withheld(f, /read-only sandbox.*Synthetic start failure/i)
  assert.deepEqual(f.interrupts, [])
})

test('a completed edit during the final checkout observation prevents publication', async (t) => {
  const checkout = { branch: 'main', dirty: false }
  const after = Promise.withResolvers()
  let started = false
  const f = fixture(t, { observeCheckout: () => (started ? after.promise : checkout) })
  await f.act('task', assignment)
  started = true
  const turn = f.turn()
  await f.finish()
  f.event('item/completed', change(turn))
  after.resolve(checkout)
  await flush()
  withheld(f, /completed file change/i)
  assert.deepEqual(f.interrupts, [])
})

test('an unconfirmed planning stop explains the edit and keeps its warning after interruption', async (t) => {
  const f = fixture(t, {
    interrupt() {
      throw Object.assign(new Error('Synthetic timeout'), { code: 'CODEX_RPC_TIMEOUT' })
    },
  })
  await f.act('task', assignment)
  const turn = f.turn()
  f.event('item/completed', change(turn))
  await flush()
  const [review] = f.view().issues
  assert.equal(review.kind, 'stop')
  assert.match(review.reason, /completed file change/i)
  assert.match(review.reason, /may still be running/i)
  assert.match(review.title, /Planning conflict/)
  f.event('turn/completed', { turn: { id: turn, status: 'interrupted' } })
  await flush()
  withheld(f, /completed file change/i)
  assert.ok(!f.view().issues[0].stop)
})
