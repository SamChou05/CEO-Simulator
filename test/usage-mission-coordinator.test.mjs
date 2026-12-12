import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const owners = ['Lead', 'Docs', 'Web', 'QA']
const plan = (turnLimit, workers) => ({
  missionId: 'release',
  goal: 'Prepare a release',
  turnLimit,
  steps: workers.map((worker) => ({ id: worker, worker, title: 'Check ' + worker, deps: [] })),
})
const increase = (total, additional = 1) => ({ missionId: 'release', total, turnLimit: total, additional })

// No project caps. The mission alone must reserve pending starts, recover
// capacity and enforce its allowance across independently scheduled workers.
function fixture(t, beforeBind) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Audit', '/fixture', 'main')
  project.workers = owners.map((name) => ({ id: name, name, role: name, lead: name === 'Lead', chat: [] }))
  db.save(project)
  const starts = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, args) => {
    if (method !== 'turn/start') return {}
    starts.push(args.threadId)
    if (client.rejectNext) {
      client.rejectNext = false
      throw new Error('Lost turn/start response')
    }
    return { turn: { id: id() } }
  }
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async (_, w) => {
    await beforeBind?.(w)
    w.codex = w.id
  }
  const p = c.projects[0]
  const act = async (type, data) => {
    const result = await c.action({ type, project: p.id, key: id(), ...data })
    await flush()
    return result
  }
  const finish = async (w) => {
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const view = () => c.snapshot().projects[0]
  return { db, starts, client, c, p, act, finish, view }
}

test('parallel reservations become a single mission decision and each increase releases only its allowance', async (t) => {
  const binding = Promise.withResolvers()
  const { db, starts, c, p, act, view } = fixture(t, () => binding.promise)
  const launch = plan(2, owners)
  await act('launchMission', launch)
  assert.deepEqual(starts, [])
  assert.equal(view().usage.missions[0].total, 0)
  assert.deepEqual(
    view().usage.waits.map((w) => w.kind),
    ['capacity', 'capacity'],
  )
  assert.deepEqual(view().issues, [])

  binding.resolve()
  await flush()
  c.pump(p)
  assert.deepEqual(starts, ['Lead', 'Docs'])
  const { issues, usage } = view()
  assert.deepEqual(
    issues.map((i) => i.id),
    ['budget:mission:release'],
  )
  assert.equal(issues[0].title, 'Review the mission limit for “Prepare a release”')
  assert.deepEqual(p.issues, [])
  assert.equal(usage.waits.length, 2)
  for (const wait of usage.waits) {
    assert.equal(wait.kind, 'mission')
    assert.equal(wait.root, 'mission:release')
    assert.equal(wait.workRoot, 'task:mission:release:' + wait.worker)
  }
  assert.deepEqual(
    p.tasks.slice(2).map((task) => task.status),
    ['queued', 'queued'],
  )
  assert.equal(p.events.filter((e) => e.kind === 'warning').length, 1)

  const request = { key: id(), ...increase(2) }
  await act('usageMissionIncrease', request)
  await act('usageMissionIncrease', request)
  await assert.rejects(act('usageMissionIncrease', increase(2)), /mission budget has changed/)
  await act('launchMission', launch)
  assert.deepEqual(starts, ['Lead', 'Docs', 'Web'])
  assert.equal(view().usage.waits[0].worker, 'QA')
  assert.equal(db.load()[0].missions[0].turnLimit, 3)
  assert.deepEqual(
    db
      .history(p)
      .filter((e) => e.usage)
      .map((e) => e.usage),
    [
      { action: 'hold', root: 'mission:release' },
      { action: 'usageMissionIncrease', root: 'mission:release' },
      { action: 'hold', root: 'mission:release' },
    ],
  )
  await act('usageMissionIncrease', increase(3))
  assert.deepEqual(starts, owners)
  assert.equal(view().usage.missions[0].total, 4)
  assert.deepEqual(view().issues, [])
  assert.equal(p.tasks.length, 4)
})

test('a cancelled sibling cannot suppress a new decision after an increase', async (t) => {
  const { starts, p, act, view } = fixture(t)
  await act('launchMission', plan(1, owners))
  await act('cancel', { id: 'mission:release:Docs' })
  await act('usageMissionIncrease', increase(1))
  assert.deepEqual(starts, ['Lead', 'Web'])
  assert.deepEqual(
    view().usage.waits.map((w) => w.worker),
    ['QA'],
  )
  assert.equal(view().issues.length, 1)
  assert.equal(p.events.filter((e) => e.kind === 'warning').length, 2)
})

test('a failed bind gives the reserved mission turn to a sibling without another action', async (t) => {
  const binding = Promise.withResolvers()
  const { starts, p, act, view } = fixture(t, (w) => w.id === 'Lead' && binding.promise)
  await act('launchMission', plan(1, ['Lead', 'Docs']))
  assert.deepEqual(starts, [])
  assert.equal(view().usage.waits[0].kind, 'capacity')
  binding.reject(new Error('Cannot open the lead thread'))
  await flush()
  assert.deepEqual(starts, ['Docs'])
  assert.equal(p.tasks[0].status, 'failed')
  assert.equal(view().usage.missions[0].total, 1)
  assert.deepEqual(
    view().usage.roots.map((r) => r.task),
    ['mission:release:Docs'],
  )
  assert.deepEqual(view().usage.waits, [])
})

test('batched peer replies resume the stage with one additional mission turn', async (t) => {
  const { starts, c, p, act, finish, view } = fixture(t)
  const [lead, docs, web] = p.workers
  await act('launchMission', plan(3, ['Lead']))
  for (const to of [docs.id, web.id])
    c.agent(p, lead, 'relay_send', { to, kind: 'question', text: 'Ready for review?' })
  await flush()
  await finish(lead)
  for (const worker of [docs, web]) {
    worker.run.output = worker.name + ' ready'
    await finish(worker)
  }
  const replies = p.messages.filter((m) => m.replyTo)
  assert.equal(replies.length, 2)
  assert.ok(replies.every((m) => m.state === 'sent' && !m.attempt))
  assert.equal(view().usage.waits[0].kind, 'mission')
  await act('usageMissionIncrease', increase(3))
  assert.ok(replies.every((m) => m.state === 'received' && m.attempt === lead.run.key))
  await finish(lead)
  assert.deepEqual(starts, ['Lead', 'Docs', 'Web', 'Lead'])
  assert.equal(view().usage.missions[0].total, 4)
  assert.equal(view().usage.roots[0].peer, 3)
  assert.equal(p.tasks[0].status, 'completed')
})

test('an unconfirmed delegated start consumes its turn and its retry and peer delivery share the mission', async (t) => {
  const { starts, client, c, p, act, finish, view } = fixture(t)
  const [lead, docs, web] = p.workers
  await act('launchMission', plan(2, ['Lead']))
  client.rejectNext = true
  const child = c.agent(p, lead, 'relay_delegate', { to: web.id, goal: 'Check Web' }).task
  await flush()
  await finish(lead)
  await act('resume', { id: child })
  assert.deepEqual(starts, ['Lead', 'Web'])
  assert.equal(view().usage.missions[0].total, 2)
  assert.equal(view().usage.waits[0].task, child)
  await act('usageMissionIncrease', increase(2))
  assert.equal(web.run.task, child)
  const { message } = c.agent(p, web, 'relay_send', { to: docs.id, kind: 'message', text: 'Review this' })
  assert.equal(view().usage.waits[0].message, message)
  assert.equal(p.messages[0].state, 'sent')
  await act('usageMissionIncrease', increase(3, 2))
  assert.equal(docs.run.delivery, message)
  await finish(docs)
  await finish(web)
  await finish(lead)
  assert.deepEqual(starts, ['Lead', 'Web', 'Web', 'Docs', 'Lead'])
  assert.equal(view().usage.missions[0].total, 5)
  assert.deepEqual(view().usage.roots, [
    { root: 'task:mission:release:Lead', task: 'mission:release:Lead', total: 5, turns: 5, peer: 1 },
  ])
  assert.ok(p.tasks.every((task) => task.status === 'completed'))
})

test('a resumed bind cannot reserve a slot after a sibling spends the mission allowance', async (t) => {
  const gate = Promise.withResolvers()
  const { p, act, view, starts, finish } = fixture(t, (w) => w.id === 'Lead' && gate.promise)
  await act('usageLimits', { concurrent: 1, turns: 0, peer: 0 })
  await act('launchMission', plan(1, ['Lead', 'Docs']))
  await act('pauseWorker', { worker: 'Lead', paused: true, expectedRevision: 0 })
  assert.deepEqual(starts, ['Docs'])
  await act('pauseWorker', { worker: 'Lead', paused: false, expectedRevision: 1 })
  await act('task', { worker: 'QA', title: 'Independent check' })
  await finish(p.workers.find((w) => w.id === 'Docs'))
  assert.deepEqual(starts, ['Docs', 'QA'])

  gate.resolve()
  await flush()
  assert.deepEqual(starts, ['Docs', 'QA'])
  assert.equal(view().usage.missions[0].total, 1)
  assert.deepEqual(
    view().usage.waits.map((w) => [w.worker, w.kind]),
    [['Lead', 'mission']],
  )
})

test('two pending binds sharing a final mission turn leave the other slot for unrelated work', async (t) => {
  const gates = { Lead: Promise.withResolvers(), Docs: Promise.withResolvers() }
  const { act, starts, view } = fixture(t, (w) => gates[w.id]?.promise)
  await act('usageLimits', { concurrent: 2, turns: 0, peer: 0 })
  await act('launchMission', plan(1, ['Lead', 'Docs']))
  await act('pauseWorker', { worker: 'Lead', paused: true, expectedRevision: 0 })
  await act('pauseWorker', { worker: 'Lead', paused: false, expectedRevision: 1 })
  assert.equal(view().usage.workers.filter((w) => w.active).length, 1)
  await act('task', { worker: 'QA', title: 'Independent check' })
  assert.deepEqual(starts, ['QA'])

  // Either bind can win the final dispatch check. Only one may spend it.
  gates.Docs.resolve()
  await flush()
  gates.Lead.resolve()
  await flush()
  assert.deepEqual(starts, ['QA', 'Docs'])
  assert.equal(view().usage.missions[0].total, 1)
  assert.equal(view().usage.waits[0].worker, 'Lead')
  assert.equal(view().usage.waits[0].kind, 'mission')
})
