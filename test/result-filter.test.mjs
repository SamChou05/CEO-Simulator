import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { newTask } from '../server/assignments.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { resultContext } from '../server/result-context.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const prefix = 'PRIVATE_before\n'
const excerpt = 'Reviewed excerpt 🧪'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-result-filter-'))
  const path = join(dir, 'relay.db')
  let db = new Store(path)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const source = makeProject('Source', '/fixture/source', 'main')
  const target = makeProject('Destination', '/fixture/destination', 'main')
  const worker = 'agent'
  source.workers.push({ id: worker, name: 'Author', codex: 'author', chat: [] })
  target.workers.push({ id: worker, name: 'Reviewer', codex: 'receiver', queuePaused: true, chat: [] })
  const task = newTask(source, source.workers[0], { title: 'PRIVATE_original_goal' })
  Object.assign(task, {
    status: 'completed',
    result: prefix + excerpt + 'PRIVATE_after',
    attempts: [
      { id: 'original-attempt', turn: 'original-turn', worker, status: 'completed', cwd: source.cwd },
    ],
  })
  source.tasks.push(task)
  db.save(source)
  db.save(target)

  let c
  let loseAck = false
  const starts = []
  const saved = () => db.load().find((p) => p.id === target.id)
  function restart() {
    if (c) {
      db.close()
      db = new Store(path)
    }
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        assert.equal(method, 'turn/start')
        starts.push({ params, reservation: saved() })
        if (loseAck) throw new Error('Lost acknowledgement')
        return { turn: { id: id() } }
      },
    })
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
  }
  restart()
  const act = async (type, fields) => {
    const result = await c.action({ type, project: target.id, key: id(), ...fields })
    await flush()
    return result
  }
  const send = (text) => act('message', { kind: 'message', defer: true, to: worker, text })
  async function assign(limit = true, intent = id()) {
    const p = c.snapshot().projects.find((p) => p.id === target.id)
    const [owner] = p.workers
    const a = {
      project: source.id,
      key: id(),
      intent,
      destination: target.id,
      to: worker,
      title: 'Check the contract',
      expected: 'Report the outcome',
      review: false,
      prior: [],
      expectedOwner: owner.missionVersion,
      expectedContext: digest(resultContext(p, owner)),
      ...(limit && { limitDeferred: true }),
      source: {
        task: task.id,
        worker,
        attempt: task.attempts[0].id,
        version: assignmentVersion(task),
        digest: digest(task.result),
        start: prefix.length,
        end: prefix.length + excerpt.length,
      },
    }
    const receipt = await act('sendResult', a)
    return async () => {
      assert.deepEqual(await act('sendResult', a), receipt)
      assert.deepEqual(await act('sendResult', { ...a, key: id() }), receipt)
    }
  }
  async function run(fault) {
    if (fault === 'storage')
      db.db.exec(`
      CREATE TEMP TRIGGER reject_filter BEFORE INSERT ON projects
      WHEN json_extract(NEW.data,'$.tasks[0].attempts[0].resultFilter') IS NOT NULL
      BEGIN SELECT RAISE(ABORT,'Cannot save reservation'); END;
    `)
    loseAck = fault === 'ack'
    await act('pauseWorker', { worker, paused: false, expectedRevision: 0 })
    loseAck = false
    if (fault === 'storage') db.db.exec('DROP TRIGGER reject_filter')
  }
  async function finish() {
    const p = c.projects.find((p) => p.id === target.id)
    const [w] = p.workers
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  return { act, send, assign, run, finish, saved, restart, starts }
}

test('malformed handoff identity cannot save a selection that dispatch would reject', async (t) => {
  const { assign, saved, starts } = fixture(t)
  const before = saved()
  await assert.rejects(assign(true, '\ud800'), /Invalid result handoff/)
  assert.deepEqual(saved(), before)
  assert.equal(starts.length, 0)
})

function delivered({ params }) {
  return JSON.parse(groupText(params.additionalContext, 'relayDeferred') || '[]').map((m) => m.id)
}

function checkHandoff(start, ids, skipped) {
  const { params, reservation } = start
  const task = reservation.tasks.find((t) => t.handoff)
  const attempt = task.attempts.at(-1)
  assert.equal(params.threadId, 'receiver')
  assert.equal(attempt.id, params.clientUserMessageId)
  assert.equal(task.resultFilter, undefined)
  assert.equal(task.moveNote, undefined)
  assert.equal(attempt.moveNote, undefined)
  assert.equal(attempt.skippedDeferred, skipped)
  assert.deepEqual(attempt.deferred, ids.length ? ids : undefined)
  assert.deepEqual(delivered(start), ids)
  assert.deepEqual(JSON.parse(groupText(params.additionalContext, 'relayEvidence')), [
    { id: 'E1', kind: 'result', text: excerpt, edited: false },
  ])
  assert.doesNotMatch(
    JSON.stringify(params),
    /PRIVATE_|original-attempt|onlyDeferred|skipDeferred|resultFilter/,
  )
  return attempt.resultFilter
}

for (const limit of [false, true]) {
  test(
    'empty reviewed queue after restart ' +
      (limit ? 'excludes later arrivals once' : 'retains default delivery'),
    async (t) => {
      const f = fixture(t)
      const replay = await f.assign(limit)
      f.restart()
      const late = await f.send('Arrived after review')
      await replay()
      const [task] = f.saved().tasks
      const filter = limit ? { worker: 'agent', intent: task.handoff.intent, skipDeferred: true } : undefined
      assert.deepEqual(task.resultFilter, filter)
      assert.equal(f.starts.length, 0)
      await f.run()
      assert.equal(f.starts.length, 1)
      assert.deepEqual(checkHandoff(f.starts[0], limit ? [] : [late], limit ? 1 : undefined), filter)
      if (limit) assert.doesNotMatch(JSON.stringify(f.starts[0].params), /Arrived after review/)
      await f.finish()
      await replay()
      assert.equal(f.saved().tasks.length, 1)
      assert.equal(f.starts.length, 1)
      await f.act('task', { worker: 'agent', title: 'Next ordinary task' })
      assert.deepEqual(f.starts.map(delivered), limit ? [[], [late]] : [[late], []])
    },
  )
}

test('only surviving reviewed messages arrive in order and get one receipt each', async (t) => {
  const f = fixture(t)
  const first = await f.send('First')
  const obsolete = await f.send('PRIVATE_dismissed')
  const last = await f.send('Last')
  const replay = await f.assign()
  await f.act('dismissDeferred', { id: obsolete })
  const late = await f.send('PRIVATE_late')
  f.restart()
  await f.run()
  assert.equal(f.starts.length, 1)
  const filter = checkHandoff(f.starts[0], [first, last], 1)
  assert.deepEqual(filter.onlyDeferred, [first, obsolete, last])
  await f.finish()
  f.restart()
  await replay()
  assert.equal(f.starts.length, 1)
  const {
    tasks: [task],
    messages,
    workers: [worker],
  } = f.saved()
  assert.equal(task.attempts.length, 1)
  for (const key of [first, last]) {
    const message = messages.find((m) => m.id === key)
    assert.equal(message.state, 'received')
    assert.equal(message.attempt, task.attempts[0].id)
    assert.equal(worker.chat.filter((m) => m.id === key).length, 1)
  }
  assert.equal(messages.find((m) => m.id === late).attempt, undefined)
})

test('review does not reserve messages consumed by earlier work or replace dismissed ones', async (t) => {
  const f = fixture(t)
  await f.act('task', { worker: 'agent', title: 'Earlier work' })
  const first = await f.send('PRIVATE_earlier')
  const removed = await f.send('PRIVATE_dismissed')
  await f.assign()
  await f.act('dismissDeferred', { id: removed })
  f.restart()
  await f.run()
  assert.deepEqual(f.starts.map(delivered), [[first]])
  const late = await f.send('PRIVATE_late')
  await f.finish()
  assert.equal(f.starts.length, 2)
  const filter = checkHandoff(f.starts[1], [], 1)
  assert.deepEqual(filter.onlyDeferred, [first, removed])
  await f.finish()
  assert.equal(f.starts.length, 2)
  assert.equal(f.saved().messages.find((m) => m.id === late).state, 'sent')
})

for (const fault of ['storage', 'ack']) {
  test(
    'reviewed handoff after ' +
      (fault === 'storage'
        ? 'failed reservation retries with its filter'
        : 'lost acknowledgement never repeats the selected delivery'),
    async (t) => {
      const f = fixture(t)
      const chosen = await f.send('Included once')
      const replay = await f.assign()
      const late = await f.send('PRIVATE_late')
      const [pending] = f.saved().tasks
      const filter = { worker: 'agent', intent: pending.handoff.intent, onlyDeferred: [chosen] }
      assert.deepEqual(pending.resultFilter, filter)
      await f.run(fault)
      f.restart()
      await replay()
      const {
        tasks: [task],
        issues,
      } = f.saved()
      const sent = fault === 'ack'
      assert.equal(f.starts.length, Number(sent))
      assert.deepEqual(task.resultFilter, sent ? undefined : filter)
      assert.deepEqual(task.attempts[0].resultFilter, sent ? filter : undefined)
      assert.equal(task.attempts[0].skippedDeferred, sent ? 1 : undefined)
      const deliveries = issues.filter((i) => i.kind === 'delivery')
      assert.deepEqual(
        deliveries.map((i) => i.message),
        sent ? [chosen] : [],
      )
      await f.act('resume', { id: task.id })
      assert.equal(f.starts.length, 1)
      if (sent) await f.act('resolve', { id: deliveries[0].id, answer: 'Dismiss' })
      assert.deepEqual(f.starts.map(delivered), sent ? [[chosen], [late]] : [[chosen]])
      assert.deepEqual(checkHandoff(f.starts[0], [chosen], 1), filter)
      const attempts = f.saved().tasks[0].attempts
      assert.equal(attempts.filter((a) => a.resultFilter).length, 1)
      assert.equal(attempts.filter((a) => a.deferred?.includes(chosen)).length, 1)
    },
  )
}
