import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { prepareTurn } from '../server/turn-context.mjs'
import { groupText } from './helpers/context-groups.mjs'

function child(key) {
  return {
    id: key,
    parent: 'parent',
    worker: 'builder',
    status: 'completed',
    deps: [],
    title: 'Task ' + key,
    result: 'Report ' + key,
    attempts: [
      {
        id: 'attempt-' + key,
        turn: 'turn-' + key,
        worker: 'builder',
        status: 'completed',
        startedAt: 1,
        endedAt: 2,
      },
    ],
  }
}
const ref = (task) => ({ task, worker: 'builder', attempt: 'attempt-' + task })
function project(...deps) {
  const p = makeProject('Review', '/fixture', 'main')
  p.workers = ['Lead', 'Builder'].map((name) => ({
    name,
    role: name,
    id: name.toLowerCase(),
    lead: name === 'Lead',
    codex: name,
    chat: [],
  }))
  p.tasks = [
    { id: 'parent', worker: 'lead', title: 'Review work', status: 'queued', deps: deps.map((d) => d.id) },
    ...deps,
  ]
  return p
}
function prepare(p) {
  const [lead] = p.workers
  lead.run = { key: 'receiving', task: 'parent' }
  return prepareTurn(p, lead, p.tasks[0], [], 'Instructions')
}

test('only selected child results keep local links, including gaps and distinct accounts with the same native turn', () => {
  const p = project(...['a', 'b', 'c', 'd', 'e', 'f'].map(child))
  const [parent, a, b, c, d, e, f] = p.tasks
  parent.moveNote = { omitResults: ['b'] }
  b.result = 'OMITTED'
  c.status = 'cancelled'
  d.parent = 'elsewhere'
  e.result = ''
  f.result = 'x'.repeat(4000)
  f.worker = f.attempts[0].worker = 'other'
  f.attempts[0].accountId = 'secondary'
  f.attempts[0].turn = a.attempts[0].turn
  p.workers.push({ id: 'other', accountId: 'secondary' })
  p.tasks.push(child('unlinked'))
  const { additionalContext, delegatedReports } = prepare(p)
  const rows = JSON.parse(groupText(additionalContext, 'relayResults'))
  assert.deepEqual(
    rows.map((r) => [r.id, r.source]),
    [
      ['R1', 'result'],
      ['R3', 'title'],
      ['R4', 'result'],
      ['R5', 'title'],
      ['R6', 'result'],
    ],
  )
  assert.equal(rows.at(-1).truncated, true)
  assert.deepEqual(delegatedReports, [ref('a'), { ...ref('f'), worker: 'other' }])
  assert.doesNotMatch(JSON.stringify(additionalContext), /delegatedReports|attempt-[af]|OMITTED/)
  parent.moveNote.omitResults.push('a', 'f')
  assert.equal(prepare(p).delegatedReports, undefined)
})

test('a large review resolves sources and checks history in bounded passes', () => {
  const p = project(...Array.from({ length: 100 }, (_, i) => child('step' + i)))
  let lookup = 0,
    history = 0
  const archive = Array.from({ length: 200 }, (_, i) => ({
    get id() {
      lookup++
      return 'old' + i
    },
    get attempts() {
      history++
      return []
    },
  }))
  p.tasks.splice(1, 0, ...archive)
  const { delegatedReports } = prepare(p)
  assert.equal(delegatedReports.length, 100)
  assert.ok(lookup <= archive.length * 3)
  assert.equal(history, archive.length)
})

test('never infer reports from stale, missing or ambiguous evidence or another attempt with the same prose', () => {
  for (const mutate of [
    (p, d) => delete d.result,
    (p, d) => (d.result = '   '),
    (p, d) => (d.result = ' Turn completed.\n'),
    (p, d) => (d.status = 'failed'),
    (p, d) => delete d.attempts,
    (p, d, a) => delete a.turn,
    (p, d, a) => (a.worker = 'other'),
    (p, d, a) => (a.status = 'failed'),
    (p, d, a) => d.attempts.push({ ...a, id: 'later', turn: 'later', status: 'interrupted' }),
    (p, d, a) => d.attempts.push({ ...a, turn: 'later' }),
    (p, d) => p.tasks.push({ ...d, attempts: [] }),
    (p) => p.tasks.push({ ...p.tasks[0] }),
    (p) => p.workers.push({ ...p.workers[1] }),
    (p) => p.workers.pop(),
    (p, d, a) => p.messages.push({ attempts: [{ ...a, id: 'other' }] }),
    (p, d, a) => p.messages.push({ attempts: [{ ...a, accountId: 'secondary' }] }),
  ]) {
    const p = project(child('x'))
    const [, d] = p.tasks
    mutate(p, d, d.attempts[0])
    assert.equal(prepare(p).delegatedReports?.length ?? 0, 0, String(mutate))
  }
})

function fixture(t, seed) {
  const db = new Store(':memory:')
  db.save(seed)
  t.after(() => db.close())
  const starts = []
  function boot(fail = false) {
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, args) {
        if (method !== 'turn/start') return {}
        starts.push(args)
        if (fail) throw new Error('Lost acknowledgement')
        return { turn: { id: id() } }
      },
    })
    const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    const [p] = c.projects
    const act = (type, data) => c.action({ type, key: id(), project: p.id, ...data })
    async function finish(w, output) {
      w.run.output = output
      await c.finish(p, w, { id: w.run.turn, status: 'completed' })
      await flush()
    }
    return { c, p, act, finish }
  }
  return { db, starts, boot }
}

test('a child finishing during peer-answer bind is linked to the one resumed parent turn', async (t) => {
  const seed = project()
  seed.tasks = []
  const { db, starts, boot } = fixture(t, seed)
  const { c, p, act, finish } = boot()
  const [lead, builder] = p.workers
  const parent = await act('task', { worker: lead.id, title: 'Review work' })
  await flush()
  const { task } = c.agent(p, lead, 'relay_delegate', { to: 'Builder', goal: 'Check totals' })
  await flush()
  const ask = c.agent(p, lead, 'relay_send', { to: 'Builder', kind: 'question', text: 'Which field?' })
  await flush()
  const reply = c.agent(p, builder, 'relay_send', {
    to: 'Lead',
    kind: 'message',
    text: 'Total',
    replyTo: ask.message,
  })
  const barrier = Promise.withResolvers()
  c.bind = () => barrier.promise
  await finish(lead, 'Waiting')
  assert.equal(lead.run.delivery, reply.message)
  const attempt = builder.run.key
  await finish(builder, 'Verified payment')
  barrier.resolve()
  await flush()
  assert.equal(starts.length, 3)
  assert.doesNotMatch(JSON.stringify(starts.at(-1)), /delegatedReports/)
  assert.equal(
    JSON.parse(groupText(starts.at(-1).additionalContext, 'relayResults'))[0].text,
    'Verified payment',
  )
  const attempts = db.load()[0].tasks.find((x) => x.id === parent).attempts
  assert.deepEqual(
    attempts.map((a) => a.delegatedReports),
    [undefined, [{ task, worker: builder.id, attempt }]],
  )
})

test('failed submission write and lost start acknowledgement leave no receipt, explicit retry persists just one', async (t) => {
  const { db, starts, boot } = fixture(t, project(child('x')))
  const { c, p, act } = boot(true)
  db.db.exec(
    "CREATE TEMP TRIGGER fault BEFORE INSERT ON projects WHEN json_extract(NEW.data,'$.usage.workers.\"worker:lead\".turns') > 0 BEGIN SELECT RAISE(ABORT,'write unavailable'); END",
  )
  c.pumpAll()
  await flush()
  assert.equal(starts.length, 0)
  assert.equal(p.tasks[0].attempts[0].delegatedReports, undefined)
  db.db.exec('DROP TRIGGER fault')
  await act('resume', { id: 'parent' })
  await flush()
  assert.equal(starts.length, 1)
  assert.equal(p.tasks[0].attempts[1].delegatedReports, undefined)
  const restart = boot()
  const retry = { key: id(), id: 'parent' }
  await restart.act('resume', retry)
  await flush()
  await restart.act('resume', retry)
  await flush()
  assert.equal(starts.length, 2)
  const saved = boot().p.tasks[0]
  assert.deepEqual(
    saved.attempts.map((a) => a.delegatedReports),
    [undefined, undefined, [ref('x')]],
  )
})
