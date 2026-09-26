import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-resume-queue-'))
  const file = join(dir, 'trial.sqlite')
  let db = new Store(file),
    c
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const seed = makeProject('Docs', dir, 'main')
  seed.workers = ['A', 'B'].map((name) => ({ id: name, name, codex: name, chat: [], queuePaused: true }))
  const other = id()
  db.save(seed)
  db.save({ ...seed, id: other, cwd: join(dir, 'other') })
  const starts = []
  const saved = () => db.load().find((p) => p.id === seed.id)
  async function restart(change) {
    if (change) {
      const p = saved()
      change(p)
      db.save(p)
    }
    db.close()
    db = new Store(file)
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        if (method === 'turn/steer') return {}
        assert.equal(method, 'turn/start')
        starts.push(params.threadId)
        return { turn: { id: id() } }
      },
    })
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
    await flush()
  }
  await restart()
  const view = () => c.snapshot().projects.find((p) => p.id === seed.id)
  const agent = () => view().workers.find((w) => w.id === 'A')
  async function act(type, fields) {
    const result = await c.action({ type, key: id(), project: seed.id, ...fields })
    await flush()
    return result
  }
  const send = (text, defer = false) => act('message', { to: 'A', kind: 'message', text, defer })
  const clicked = await send('Inspect this')
  const review = () => {
    const expectedVersion = view().messages.find((m) => m.id === clicked).resumeVersion
    assert.match(expectedVersion, /^[a-f0-9]{64}$/)
    return { id: clicked, worker: 'A', expectedVersion }
  }
  async function changed(change) {
    const prior = review()
    const result = await change()
    await assert.rejects(act('resumeRecipient', prior), /changed/)
    assert.notEqual(review().expectedVersion, prior.expectedVersion)
    assert.equal(agent().queuePaused, true)
    assert.deepEqual(starts, [])
    return result
  }
  return { act, send, review, agent, changed, clicked, view, saved, restart, starts, other }
}

test('receipt review covers ordered ready and waiting work, including edits that keep task IDs', async (t) => {
  const { act, agent, changed, clicked, view } = await fixture(t)
  const add = (title, deps = []) => changed(() => act('task', { worker: 'A', title, deps }))
  const first = await add('Review')
  const waiting = await add('Verify', [first])
  const last = await add('Publish')
  assert.equal(view().tasks.find((row) => row.id === waiting).status, 'waiting')
  await changed(() =>
    act('editTask', { worker: 'A', id: waiting, title: 'Verify', context: 'Use v2', deps: [first] }),
  )
  await changed(() => act('prioritize', { worker: 'A', id: last }))
  assert.deepEqual(agent().resumeQueue, {
    tasks: [last, waiting, first],
    messages: [clicked],
    deferred: [],
    next: [clicked],
  })
  await changed(() => act('cancel', { id: last }))
  assert.deepEqual(agent().resumeQueue.tasks, [waiting, first])
})

test('both immediate and deferred tails invalidate an earlier receipt across SQLite restart', async (t) => {
  const { act, send, agent, changed, clicked, restart, saved, view } = await fixture(t)
  const a = await changed(() => send('One'))
  const b = await changed(() => send('Two'))
  const x = await changed(() => send('Later one', true))
  const y = await changed(() => send('Later two', true))
  assert.deepEqual(agent().resumeQueue, {
    tasks: [],
    messages: [clicked, a, b],
    deferred: [x, y],
    next: [clicked],
  })
  // No public edit/reorder command exists for message bodies. Load changed
  // saved records under the same IDs and keep the clicked row untouched.
  for (const [first, last] of [
    [a, b],
    [x, y],
  ]) {
    await changed(() =>
      restart((p) => {
        p.messages.find((m) => m.id === last).text += ' edited'
      }),
    )
    await changed(() =>
      restart((p) => {
        const i = p.messages.findIndex((m) => m.id === first)
        const j = p.messages.findIndex((m) => m.id === last)
        ;[p.messages[i], p.messages[j]] = [p.messages[j], p.messages[i]]
      }),
    )
  }
  await changed(() => act('dismissDeferred', { id: x }))
  assert.deepEqual(agent().resumeQueue, {
    tasks: [],
    messages: [clicked, b, a],
    deferred: [y],
    next: [clicked],
  })
  const { withdrawalVersion } = view().messages.find((m) => m.id === b)
  await changed(() => act('withdrawMessage', { id: b, expectedVersion: withdrawalVersion }))
  assert.deepEqual(agent().resumeQueue.messages, [clicked, a])
  assert.doesNotMatch(JSON.stringify(saved()), /resumeQueue|resumeVersion/)
})

test('other queues and completed history leave a receipt usable, and thread resume stays independent', async (t) => {
  const { act, agent, review, other, starts, restart, send } = await fixture(t)
  const prior = review()
  await act('task', { worker: 'B', title: 'Other work' })
  await act('message', { project: other, to: 'A', kind: 'message', text: 'Other project' })
  await restart((p) =>
    p.tasks.push({
      id: 'past',
      title: 'Earlier',
      worker: 'A',
      status: 'completed',
      deps: [],
      result: 'Done',
    }),
  )
  assert.deepEqual(review(), prior)
  assert.equal(await act('resumeRecipient', prior), 'A')
  assert.equal(agent().resumeQueue, undefined)
  assert.deepEqual(starts, ['A'])
  await act('pauseWorker', { worker: 'B', paused: false, expectedRevision: 0 })
  assert.deepEqual(starts, ['A', 'B'])
  // A running conversation has no idle delivery forecast.
  await act('pauseWorker', { worker: 'A', paused: true, expectedRevision: 1 })
  const pending = await send('New queue')
  assert.deepEqual(agent().resumeQueue, { tasks: [], messages: [pending], deferred: [] })
  assert.deepEqual(starts, ['A', 'B'])
})

test('the delivery preview groups older answers to the same assignment ahead of the clicked message', async (t) => {
  const { act, agent, clicked, restart, review, starts } = await fixture(t)
  const task = await act('task', { worker: 'A', title: 'Review' })
  await restart((p) => {
    for (const id of ['one', 'two']) {
      const question = {
        id: 'ask-' + id,
        from: 'A',
        to: 'B',
        task,
        kind: 'question',
        state: 'acted',
        text: 'Which ' + id + '?',
        result: id,
        at: 1,
      }
      const reply = {
        id,
        from: 'B',
        to: 'A',
        replyTo: question.id,
        resume: task,
        kind: 'message',
        state: 'sent',
        text: id,
        at: 2,
        usageRoot: 'task:' + task,
      }
      p.messages.splice(1, 0, reply, question)
    }
  })
  assert.deepEqual(agent().resumeQueue, {
    tasks: [task],
    messages: ['one', 'two', clicked],
    deferred: [],
    next: ['one', 'two'],
  })
  await act('resumeRecipient', review())
  assert.deepEqual(starts, ['A'])
  assert.equal(agent().run.task, task)
  assert.deepEqual(agent().run.deliveries.slice(0, 2), ['one', 'two'])
})
