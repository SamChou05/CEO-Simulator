import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { workerGoalContext } from '../server/worker-goals.mjs'
import { workerPayload } from '../src/teams/create.mjs'
import { captureTeam } from '../src/teams/presets.mjs'
import { exportPreset } from '../src/teams/transfer.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const leadGoal = 'ONLY_JUNE\nKeep migrations reversible.'
const peerGoal = 'ONLY_KAI\nCheck mobile behavior.'
const checkout = { branch: 'main', dirty: false }

// Real Coordinator, binding, scheduler and SQLite persistence. Every client
// and repository belongs to the test, including after a simulated restart.
function fixture(t) {
  let db
  t.after(() => db?.close())
  const seed = makeProject('Atlas', temporaryRepository(t), 'main')
  seed.workers = [
    { id: 'lead', name: 'June', role: 'Architect', lead: true, skin: 0, chat: [] },
    { id: 'peer', name: 'Kai', role: 'Reviewer', skin: 1, chat: [] },
  ]
  const path = join(seed.cwd, 'fixture.sqlite')
  db = new Store(path)
  db.save(seed)
  const calls = []
  const starts = []
  const hooks = {}
  const unexpected = []
  t.after(() => assert.deepEqual(unexpected, []))
  let relay, client
  function connect() {
    client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      models: [{ id: 'Test', efforts: ['low', 'high'] }],
    })
    client.rpc = async (method, params) => {
      calls.push({ method, params })
      if (['thread/start', 'thread/resume', 'thread/fork'].includes(method)) {
        return {
          thread: { id: method === 'thread/resume' ? params.threadId : id() },
          sandbox: { type: 'readOnly', networkAccess: false },
          approvalPolicy: 'on-request',
          approvalsReviewer: 'user',
        }
      }
      if (method === 'turn/start') {
        starts.push(params)
        await hooks.start?.()
        return { turn: { id: id() } }
      }
      if (method === 'thread/archive') return hooks.archive?.()
      if (method === 'thread/name/set') return {}
      unexpected.push(method)
      throw new Error('Unexpected synthetic RPC ' + method)
    }
    relay = new Coordinator(db, client, undefined, { observeCheckout: () => hooks.checkout?.() ?? checkout })
    client.emit('ready')
  }
  connect()
  const project = () => relay.projects[0]
  const worker = (key = 'lead') => project().workers.find((w) => w.id === key)
  const act = async (type, data) => {
    const result = await relay.action({ type, project: seed.id, key: id(), ...data })
    await flush()
    return result
  }
  const goal = (text, expectedRevision, worker = 'lead', key = id()) =>
    act('workerGoal', { worker, text, expectedRevision, key })
  const task = (title, worker = 'lead') => act('task', { title, worker })
  async function finish(key = 'lead') {
    const w = worker(key)
    await relay.finish(project(), w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  async function tool(key, tool, args = {}) {
    const w = worker(key)
    let result
    client.answer = (_, reply) => {
      result = reply
    }
    client.emit('request', {
      id: id(),
      method: 'item/tool/call',
      params: { threadId: w.codex, turnId: w.run.turn, callId: id(), tool, arguments: args },
    })
    await flush()
    assert.equal(result?.success, true, JSON.stringify(result))
    return JSON.parse(result.contentItems[0].text)
  }
  return {
    calls,
    starts,
    hooks,
    act,
    goal,
    task,
    finish,
    tool,
    worker,
    project,
    saved: () => db.load()[0],
    history: () => db.history(project()),
    get relay() {
      return relay
    },
    async restart() {
      db.close()
      db = new Store(path)
      connect()
      await flush()
    },
  }
}

function checkDispatch(start, attempt, expected) {
  assert.equal(attempt.id, start.clientUserMessageId)
  assert.deepEqual(attempt.goal, expected)
  const context = Object.values(start.additionalContext)
    .filter((entry) => entry.kind === 'application')
    .map((entry) => entry.value)
    .join('')
  const instruction = workerGoalContext({ goal: expected })
  assert.ok(instruction && context.includes(instruction))
  assert.ok(!JSON.stringify(start.input).includes(expected.text.split('\n')[0]))
}

test('goal edits require an exact active ID and retries do not dispatch or duplicate history', async (t) => {
  const f = fixture(t)
  const pump = t.mock.method(f.relay, 'pump')
  for (const worker of ['June', 'june', 'LEAD', ' lead ', 'missing', ''])
    await assert.rejects(f.goal(leadGoal, 0, worker))
  await assert.rejects(f.goal(leadGoal, undefined))
  assert.equal(await f.goal(' ', 0), 'lead')
  assert.equal(f.saved().workers[0].goal, undefined)
  assert.deepEqual(f.history(), [])
  const key = id()
  assert.deepEqual(await Promise.all([f.goal(leadGoal, 0, 'lead', key), f.goal(leadGoal, 0, 'lead', key)]), [
    'lead',
    'lead',
  ])
  const first = f.saved().workers[0].goal
  assert.deepEqual(f.relay.snapshot().projects[0].workers[0].goal, first)
  assert.equal(first.text, leadGoal)
  assert.equal(first.revision, 1)
  assert.ok(first.at > 0)
  const privateText = /ONLY_JUNE|Keep migrations reversible/
  assert.doesNotMatch(JSON.stringify([f.relay.snapshot().projects[0].events, f.history()]), privateText)
  await f.goal(' ' + leadGoal, 1)
  await assert.rejects(f.goal(leadGoal, 0))
  await assert.rejects(f.goal('competing edit', 0))
  assert.deepEqual(f.saved().workers[0].goal, first)
  assert.equal(f.history().length, 1)
  await f.goal('', 1)
  await assert.rejects(f.goal(leadGoal, 1))
  await assert.rejects(f.goal('restore stale text', 0))
  await f.goal(leadGoal, 0, 'lead', key)
  const p = f.saved()
  assert.equal(p.workers[0].goal.text, '')
  assert.equal(p.workers[0].goal.revision, 2)
  assert.equal(p.workers[1].goal, undefined)
  assert.deepEqual(
    f.history().map((e) => e.worker),
    ['lead', 'lead'],
  )
  // No turn used the goal, so no copy should remain after clearing it,
  // including in recent activity, the durable event history or retry receipts.
  assert.doesNotMatch(JSON.stringify([p, f.history()]), privateText)
  assert.equal(pump.mock.callCount(), 0)
  assert.deepEqual(f.calls, [])
  assert.deepEqual([...p.tasks, ...p.messages, ...p.workers.flatMap((w) => w.chat)], [])
  // A malformed legacy project can contain two records for the same ID.
  f.project().workers.push({ ...f.worker('peer'), name: 'Other' })
  await assert.rejects(f.goal('ambiguous recipient', 0, 'peer'))
  assert.equal(f.worker('peer').goal, undefined)
})

test('a worker cannot accept goal changes during or after archival', async (t) => {
  const f = fixture(t)
  await f.task('Prepare')
  await f.finish()
  const gate = Promise.withResolvers()
  f.hooks.archive = () => gate.promise
  const archive = f.act('archive', { id: 'lead' })
  await flush()
  assert.equal(f.calls.at(-1).method, 'thread/archive')
  assert.ok(!f.worker().archived)
  await assert.rejects(f.goal('Archive pending', 0))
  gate.resolve()
  await archive
  assert.ok(f.worker().archived)
  await assert.rejects(f.goal('Archived', 0))
  assert.equal(f.saved().workers[0].goal, undefined)
})

test('checkout-time edits reach dispatch, later edits wait for the next queued assignment', async (t) => {
  const f = fixture(t)
  await f.act('pause', { paused: true })
  await f.task('Migrate')
  await f.task('Verify')
  await f.goal('BEFORE_CHECKOUT', 0)
  const inspected = Promise.withResolvers()
  const accepted = Promise.withResolvers()
  let atDispatch
  f.hooks.checkout = () => inspected.promise
  f.hooks.start = () => {
    atDispatch = f.saved()
    return accepted.promise
  }
  await f.act('pause', { paused: false })
  assert.ok(f.worker().run)
  assert.equal(f.starts.length, 0)
  assert.equal(f.saved().tasks[0].attempts?.length ?? 0, 0)
  await f.goal(leadGoal, 1)
  await f.act('editWorker', {
    id: 'lead',
    name: 'June',
    role: 'Architect',
    lead: true,
    model: 'Test',
    effort: 'high',
    instructions: 'Verify migrations',
  })
  const selected = f.saved().workers[0].goal
  assert.equal(selected.text, leadGoal)
  assert.equal(selected.revision, 2)
  inspected.resolve(checkout)
  await flush()
  const [first] = f.starts
  checkDispatch(first, atDispatch.tasks[0].attempts[0], selected)
  assert.equal(first.effort, 'high')
  assert.match(JSON.stringify(first.additionalContext), /Verify migrations/)
  assert.deepEqual(atDispatch.tasks[0].attempts[0].settings, { model: 'Test', effort: 'high' })
  assert.doesNotMatch(JSON.stringify(first), /BEFORE_CHECKOUT/)
  assert.equal(f.worker().run.turn, undefined)
  assert.notStrictEqual(f.project().tasks[0].attempts[0].goal, f.worker().goal)
  assert.ok(Object.isFrozen(f.project().tasks[0].attempts[0].goal))
  await f.goal('NEXT_ONLY', 2)
  const next = f.saved().workers[0].goal
  assert.deepEqual(f.worker().run.goal, selected)
  assert.deepEqual(f.saved().tasks[0].attempts[0].goal, selected)
  assert.deepEqual(f.worker().chat, [])
  delete f.hooks.start
  accepted.resolve()
  await flush()
  await f.finish()
  checkDispatch(f.starts[1], f.saved().tasks[1].attempts[0], next)
  assert.equal(f.starts[1].effort, 'high')
  assert.doesNotMatch(JSON.stringify(f.starts[1]), /ONLY_JUNE/)
  const before = f.calls.length
  await f.goal('', 3)
  assert.equal(f.calls.length, before)
  await f.task('Document')
  await f.finish()
  assert.equal(f.starts.length, 3)
  assert.doesNotMatch(JSON.stringify(f.starts[2]), /ONLY_JUNE|NEXT_ONLY|Worker goal/)
  await f.finish()
  const p = f.saved()
  assert.deepEqual(
    p.tasks.map((task) => task.attempts[0].goal),
    [selected, next, undefined],
  )
  assert.deepEqual(
    p.tasks.map((task) => p.usage.roots['task:' + task.id].total),
    [1, 1, 1],
  )
  assert.equal(
    f.calls.some((call) => call.method === 'turn/steer'),
    false,
  )
  assert.doesNotMatch(JSON.stringify(p.workers[0].chat), /ONLY_JUNE|NEXT_ONLY/)
})

test('failed preparation has no goal snapshot but a lost turn confirmation retains one', async (t) => {
  const f = fixture(t)
  await f.goal('NOT_DISPATCHED', 0)
  f.hooks.checkout = () => {
    throw new Error('Checkout unavailable')
  }
  const task = await f.task('Inspect')
  assert.equal(f.starts.length, 0)
  const [failed] = f.saved().tasks[0].attempts
  assert.equal(failed.status, 'failed')
  assert.equal(failed.goal, undefined)
  delete f.hooks.checkout
  await f.goal(leadGoal, 1)
  const selected = f.saved().workers[0].goal
  f.hooks.start = () => {
    throw new Error('Lost confirmation')
  }
  await f.act('resume', { id: task })
  await f.goal('', 2)
  const p = f.saved()
  const lost = p.tasks[0].attempts[1]
  assert.equal(lost.status, 'failed')
  checkDispatch(f.starts[0], lost, selected)
  assert.equal(f.starts.length, 1)
  assert.equal(p.usage.roots['task:' + task].total, 1)
})

test('restart preserves the exact dispatched goal and Resume uses the current revision', async (t) => {
  const f = fixture(t)
  await f.goal(leadGoal, 0)
  const previous = f.saved().workers[0].goal
  const task = await f.task('Inspect')
  await f.goal('AFTER_RESTART', 1)
  const current = f.saved().workers[0].goal
  await f.restart()
  assert.equal(f.starts.length, 1)
  assert.deepEqual(f.worker().goal, current)
  const [interrupted] = f.saved().tasks[0].attempts
  assert.equal(interrupted.status, 'interrupted')
  assert.deepEqual(interrupted.goal, previous)
  assert.doesNotMatch(JSON.stringify([f.saved().events, f.history()]), /ONLY_JUNE|AFTER_RESTART/)
  await assert.rejects(f.goal('stale edit', 1))
  await f.act('resume', { id: task })
  await f.finish()
  const attempts = f.saved().tasks[0].attempts
  assert.equal(attempts.length, 2)
  checkDispatch(f.starts[0], attempts[0], previous)
  checkDispatch(f.starts[1], attempts[1], current)
  assert.doesNotMatch(JSON.stringify(f.starts[1]), /ONLY_JUNE/)
  const resume = f.calls.find((c) => c.method === 'thread/resume')
  assert.equal(resume.params.config['features.goals'], false)
})

test('peer deliveries use the recipient goal and team tools, templates and forks omit both goals', async (t) => {
  const f = fixture(t)
  await f.goal(leadGoal, 0)
  await f.goal(peerGoal, 0, 'peer')
  await f.task('Compare releases')
  const { message } = await f.tool('lead', 'relay_send', {
    to: 'peer',
    kind: 'message',
    text: 'Review release notes',
  })
  const p = f.saved()
  const delivery = p.messages.find((m) => m.id === message)
  assert.equal(delivery.from, 'lead')
  assert.equal(delivery.to, 'peer')
  checkDispatch(f.starts[1], delivery.attempts[0], p.workers[1].goal)
  assert.doesNotMatch(JSON.stringify(f.starts[1]), /ONLY_JUNE/)
  assert.doesNotMatch(JSON.stringify(f.starts[0]), /ONLY_KAI/)
  const team = await f.tool('peer', 'relay_team')
  assert.equal(team.team.length, 2)
  const members = captureTeam(p)
  assert.deepEqual(
    members.map((member) => member.name),
    ['June', 'Kai'],
  )
  const preset = exportPreset({ id: 'roles', kind: 'team', name: 'Core team', members })
  const payload = workerPayload({ ...members[0], goal: p.workers[0].goal }, p)
  assert.doesNotMatch(
    JSON.stringify([team, members, preset, payload, p.notes, p.brief, p.calls]),
    /ONLY_JUNE|ONLY_KAI/,
  )
  await f.finish('peer')
  await f.finish()
  const fork = await f.act('worker', { fork: 'lead', name: 'Copy', role: 'Reviewer' })
  const request = f.calls.find((c) => c.method === 'thread/fork').params
  assert.equal(request.threadId, f.worker().codex)
  assert.equal(request.config['features.goals'], false)
  assert.equal(request.deferGoalContinuation, true)
  assert.equal(f.worker(fork).goal, undefined)
  await f.task('Verify fork', fork)
  assert.equal(f.starts.at(-1).threadId, f.worker(fork).codex)
  assert.notEqual(f.worker(fork).codex, f.worker().codex)
  const setup = f.calls.filter(({ method }) => method.startsWith('thread/'))
  assert.doesNotMatch(JSON.stringify([setup, f.worker(fork).chat, f.starts.at(-1)]), /ONLY_JUNE|ONLY_KAI/)
  assert.equal(f.saved().tasks.at(-1).attempts[0].goal, undefined)
})

test('planning includes only the lead goal without changing read-only policy or assigning work', async (t) => {
  const f = fixture(t)
  await f.goal(leadGoal, 0)
  await f.goal(peerGoal, 0, 'peer')
  await f.act('task', { worker: 'lead', title: 'Plan the rollout', planOnly: true })
  const [start] = f.starts
  const p = f.saved()
  const [attempt] = p.tasks[0].attempts
  checkDispatch(start, attempt, p.workers[0].goal)
  assert.ok(attempt.planning)
  assert.equal(start.approvalPolicy, 'never')
  assert.deepEqual(start.sandboxPolicy, { type: 'readOnly', networkAccess: false })
  assert.ok(start.outputSchema)
  assert.doesNotMatch(JSON.stringify(start), /ONLY_KAI/)
  const { team } = await f.tool('lead', 'relay_team')
  assert.deepEqual(
    team.map((w) => w.id),
    ['lead', 'peer'],
  )
  assert.doesNotMatch(JSON.stringify(team), /ONLY_JUNE|ONLY_KAI/)
  assert.equal(f.starts.length, 1)
  assert.equal(f.saved().tasks.length, 1)
})
