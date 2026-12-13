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
const ordinary = (key) => ({ ...child(key), parent: undefined })
const ref = (task) => ({ task, worker: 'builder', attempt: 'attempt-' + task })
const input = (task, id, truncated = false) => ({ ...ref(task), id, truncated })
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

test('mixed sources retain exact report numbers and wire truncation without copying text', () => {
  const p = project(ordinary('one'), ordinary('two'), ordinary('three'), child('four'), child('other'))
  const [parent, one, , three, , other] = p.tasks
  parent.moveNote = { omitResults: ['two'] }
  one.result = 'same tail'
  three.result = 'x'.repeat(4000) + one.result
  other.parent = 'different'
  const { additionalContext, delegatedReports, inputReports } = prepare(p)
  assert.deepEqual(delegatedReports, [ref('four')])
  assert.deepEqual(inputReports, [input('one', 'R1'), input('three', 'R3', true)])
  const rows = JSON.parse(groupText(additionalContext, 'relayResults'))
  assert.deepEqual(
    rows.map((r) => r.id),
    ['R1', 'R3', 'R4', 'R5'],
  )
  assert.doesNotMatch(JSON.stringify(additionalContext), /inputReports|delegatedReports|Report two/)
  parent.moveNote.omitResults.push('one', 'three')
  assert.equal(prepare(p).inputReports, undefined)
})

test('a stale assignment or recipient alias cannot inherit receipts, nor can an imported command placeholder', () => {
  const p = project(ordinary('source'), ordinary('command'))
  p.workers[1].imported = true
  p.tasks[2].result = 'RELAY_attempt-command {"tool":"relay_send"}'
  assert.deepEqual(prepare(p).inputReports, [input('source', 'R1')])
  const [lead] = p.workers
  const [task] = p.tasks
  for (const [worker, assignment] of [
    [{ ...lead }, task],
    [lead, { ...task }],
  ]) {
    assert.equal(prepareTurn(p, worker, assignment, [], 'Instructions').inputReports, undefined)
  }
})

test('starts without attributable reports skip history checks', () => {
  const p = project(ordinary('placeholder'))
  p.tasks[1].result = 'Turn completed.'
  p.messages.push({
    get attempts() {
      assert.fail('unrelated history read')
    },
  })
  assert.equal(prepare(p).confirmReports, undefined)
})

test('a large review resolves sources and checks history in bounded passes', () => {
  const p = project(...Array.from({ length: 100 }, (_, i) => child('step' + i)), ordinary('extra'))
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
  const { delegatedReports, inputReports } = prepare(p)
  assert.deepEqual(inputReports, [input('extra', 'R101')])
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
    (p, d, a) => (a.endedAt = 0),
    (p, d, a) => (a.id = 'bad id'),
    (p, d, a) => (a.id = 'receiving'),
    (p, d, a) => (a.accountId = 'different'),
    (p, d, a) => p.messages.push({ attempts: [a] }),
    (p) => p.messages.push({ attempts: [{ id: 'receiving' }] }),
    (p) => (p.tasks[0].attempts = [{ id: 'receiving', startedAt: 1 }]),
    (p, d) => p.tasks[0].deps.push(d.id),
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
    for (const source of [child, ordinary]) {
      const p = project(source('x'))
      const [, d] = p.tasks
      mutate(p, d, d.attempts[0])
      const result = prepare(p)
      assert.equal(result.delegatedReports?.length ?? 0, 0, String(mutate))
      assert.equal(result.inputReports, undefined, String(mutate))
    }
  }
})

function fixture(t, seed) {
  const db = new Store(':memory:')
  db.save(seed)
  t.after(() => db.close())
  const starts = []
  function boot(fail = false, acknowledge = id) {
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, args) {
        if (method !== 'turn/start') return {}
        starts.push(args)
        if (fail) throw new Error('Lost acknowledgement')
        return { turn: { id: acknowledge(p) } }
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
  const { db, starts, boot } = fixture(t, project(child('x'), ordinary('y')))
  const { c, p, act } = boot(true)
  db.db.exec(
    "CREATE TEMP TRIGGER fault BEFORE INSERT ON projects WHEN json_extract(NEW.data,'$.usage.workers.\"worker:lead\".turns') > 0 BEGIN SELECT RAISE(ABORT,'write unavailable'); END",
  )
  c.pumpAll()
  await flush()
  assert.equal(starts.length, 0)
  assert.equal(p.tasks[0].attempts[0].delegatedReports, undefined)
  assert.equal(p.tasks[0].attempts[0].inputReports, undefined)
  db.db.exec('DROP TRIGGER fault')
  await act('resume', { id: 'parent' })
  await flush()
  assert.equal(starts.length, 1)
  assert.equal(p.tasks[0].attempts[1].delegatedReports, undefined)
  assert.equal(p.tasks[0].attempts[1].inputReports, undefined)
  const restart = boot()
  const retry = { key: id(), id: 'parent' }
  await restart.act('resume', retry)
  await flush()
  await restart.act('resume', retry)
  await flush()
  assert.equal(starts.length, 2)
  const saved = boot().p.tasks[0]
  assert.deepEqual(
    saved.attempts.map((a) => a.inputReports),
    [undefined, undefined, [input('y', 'R2')]],
  )
  assert.deepEqual(
    saved.attempts.map((a) => a.delegatedReports),
    [undefined, undefined, [ref('x')]],
  )
})

test('interrupted reassignment keeps its own accepted inputs across restart and Resume', async (t) => {
  const seed = project(...['api', 'web', 'qa'].map(ordinary))
  seed.paused = true
  Object.assign(seed.tasks[0], {
    worker: 'builder',
    status: 'interrupted',
    attempts: [{ id: 'source', worker: 'builder', status: 'interrupted', startedAt: 1, endedAt: 2 }],
  })
  const { db, starts, boot } = fixture(t, seed)
  const first = boot()
  const snapshot = first.c.snapshot().projects[0]
  await first.act('reassign', {
    id: 'parent',
    worker: 'lead',
    expectedWorker: 'builder',
    expectedStatus: 'interrupted',
    expectedTurnId: null,
    expectedOwner: snapshot.workers[0].missionVersion,
    expectedAssignmentVersion: snapshot.tasks[0].assignmentVersion,
    moveNote: { attempt: 'source', omitResults: ['web'] },
  })
  assert.equal(starts.length, 0)
  await boot().act('pause', { paused: false })
  await flush()
  const restart = boot()
  const task = restart.p.tasks[0]
  assert.equal(task.status, 'interrupted')
  const selected = [input('api', 'R1'), input('qa', 'R3')]
  assert.deepEqual(task.attempts.at(-1).inputReports, selected)
  await restart.act('resume', { id: 'parent' })
  await flush()
  assert.deepEqual(
    starts.map(({ additionalContext }) =>
      JSON.parse(groupText(additionalContext, 'relayResults')).map((r) => r.id),
    ),
    [
      ['R1', 'R3'],
      ['R1', 'R2', 'R3'],
    ],
  )
  assert.deepEqual(
    db.load()[0].tasks[0].attempts.map((a) => a.inputReports),
    [undefined, selected, [selected[0], input('web', 'R2'), selected[1]]],
  )
})

test('a bad or ambiguous acknowledgement suppresses links without failing or resubmitting the turn', async (t) => {
  for (const [name, acknowledge] of [
    ['invalid', () => 'bad id'],
    ['number', () => 45],
    ['ordinary source', () => 'turn-api'],
    ['child source', () => 'turn-qa'],
    [
      'unrelated task',
      (p) => {
        p.tasks.push(ordinary('other'))
        return 'turn-other'
      },
    ],
    [
      'unrelated message',
      (p) => {
        p.messages.push({
          id: 'past',
          state: 'acted',
          attempts: [{ id: 'other', worker: 'builder', turn: 'reply' }],
        })
        return 'reply'
      },
    ],
    [
      'reused key',
      (p) => {
        p.messages.push({
          id: 'past',
          state: 'acted',
          attempts: [{ id: p.workers[0].run.key, turn: 'prior' }],
        })
        return 'new'
      },
    ],
    [
      'account changed',
      (p) => {
        p.workers[0].accountId = 'secondary'
        return 'new'
      },
    ],
    [
      'source account changed',
      (p) => {
        p.workers[1].accountId = 'secondary'
        return 'new'
      },
    ],
    [
      'thread rebound',
      (p) => {
        p.workers[0].codex = 'different'
        return 'new'
      },
    ],
    [
      'attempt rebound',
      (p) => {
        p.tasks[0].attempts.at(-1).worker = 'builder'
        return 'new'
      },
    ],
  ]) {
    const { boot, starts } = fixture(t, project(ordinary('api'), child('qa')))
    const { c, p } = boot(false, acknowledge)
    c.pumpAll()
    await flush()
    const [attempt] = p.tasks[0].attempts
    assert.equal(starts.length, 1, name)
    assert.equal(attempt.status, 'working', name)
    assert.equal(attempt.inputReports, undefined, name)
    assert.equal(attempt.delegatedReports, undefined, name)
  }
})

test('a confirmed receiving turn may reuse the native turn of a different account', async (t) => {
  const seed = project(ordinary('api'), child('qa'))
  seed.workers[1].accountId = 'secondary'
  for (const task of seed.tasks.slice(1)) task.attempts[0].accountId = 'secondary'
  const { boot, starts } = fixture(t, seed)
  const { c, p } = boot(false, () => 'turn-api')
  c.pumpAll()
  await flush()
  assert.equal(starts.length, 1)
  const [attempt] = p.tasks[0].attempts
  assert.deepEqual(attempt.inputReports, [input('api', 'R1')])
  assert.deepEqual(attempt.delegatedReports, [ref('qa')])
})
