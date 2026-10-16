// Installed Codex, disposable home and repository, scripted loopback responses only.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker } from './helpers/context-groups.mjs'

const question = 'How many items belong in each box?'
const answer = 'Pack 12 items per box.'
const goal = 'How many boxes will hold 48 items?'
const userText = (input) =>
  input.filter((i) => i.role === 'user').flatMap((i) => i.content.map((part) => part.text))

async function stop(client) {
  if (!client.proc) return
  const stopped = once(client, 'offline')
  client.close()
  await stopped
}

function warehouse(root, client) {
  const path = join(root, 'trial.sqlite')
  const turns = []
  const calls = []
  let db = new Store(path),
    relay
  db.save(makeProject('Warehouse', root, 'main'))
  const boot = () => {
    client.on('event', ({ method, params }) => {
      if (method === 'turn/started') turns.push([params.threadId, params.turn.id])
    })
    client.on('request', ({ method, params }) => {
      if (method === 'item/tool/call') calls.push(params.tool)
    })
    relay = new Coordinator(db, client)
    return relay.projects[0]
  }
  const project = boot()
  const close = async () => {
    await stop(client)
    db.close()
  }
  return {
    project,
    turns,
    calls,
    act: (type, fields) => relay.action({ type, key: id(), project: project.id, ...fields }),
    view: () => relay.snapshot().projects[0],
    savedProject: () => db.load()[0],
    disconnect: () => stop(client),
    close,
    async restart() {
      await close()
      db = new Store(path)
      client = new Codex()
      await client.connect()
      return boot()
    },
  }
}

test(
  'a paused peer reply resumes the original native thread once after name reuse and restart',
  { timeout: 20000 },
  async (t) => {
    const release = Promise.withResolvers()
    const { root, c, requests } = await isolated(t, async ({ input }, n) => {
      const user = userText(input).at(-1)
      if (n === 1) {
        assert.equal(user, goal)
        return tool('relay_send', { to: 'Packing', kind: 'question', text: question })
      }
      if (n === 2) return 'Waiting for the box size.'
      if (n === 3) {
        // Address the reply using only the question delivered by the CLI.
        const [, replyTo] = /^Relay question from Shipping \(ID ([^)]+)\)/.exec(user)
        const [, to] = /relay_send to="([^"]+)"/.exec(user)
        await release.promise
        return tool('relay_send', { kind: 'message', to, replyTo, text: answer })
      }
      if (n === 4) return 'Answered directly.'
      if (n === 5) {
        assert.match(user, /^Relay message from Packing /)
        assert.ok(user.endsWith(answer))
        const original = userText(input).find((text) => text === goal)
        assert.ok(original, 'Missing original assignment in resumed conversation')
        const items = original.match(/(\d+) items/)[1]
        const size = user.match(/(\d+) items per box/)[1]
        return Math.ceil(items / size) + ' boxes.'
      }
      throw new Error('Unexpected extra request')
    })
    const { act, view, turns, calls, restart, savedProject, disconnect, close, project } = warehouse(root, c)
    try {
      let p = project
      const shipping = await act('worker', { name: 'Shipping', role: 'Planner' })
      const packing = await act('worker', { name: 'Packing', role: 'Specialist' })
      const other = await act('worker', { name: 'Labels', role: 'Printer' })
      // Hold the question until the original turn ends, then hold its answer.
      await act('pauseWorker', { worker: packing, paused: true, expectedRevision: 0 })
      const task = await act('task', { worker: shipping, title: goal })
      await until(() => p.tasks[0].status === 'waiting' && !p.workers[0].run, 'Shipping to wait')
      await act('pauseWorker', { worker: shipping, paused: true, expectedRevision: 0 })
      // Hold turn/start confirmation until the provider sees the question
      // and the original asker's name belongs to someone else.
      const rpc = c.rpc.bind(c)
      let started = false
      t.mock.method(c, 'rpc', async (method, ...args) => {
        const result = await rpc(method, ...args)
        if (method === 'turn/start') {
          started = true
          await release.promise
        }
        return result
      })
      await act('pauseWorker', { worker: packing, paused: false, expectedRevision: 1 })
      await until(() => started && requests.length === 3, 'specialist prompt before acknowledgement')
      const delivered = userText(requests[2].input).at(-1)
      const [pending] = p.messages
      assert.ok(delivered.startsWith(`Relay question from Shipping (ID ${pending.id})`))
      assert.ok(delivered.includes(`relay_send to="${shipping}"`))
      assert.ok(delivered.endsWith('\n' + question))
      await act('editWorker', { id: shipping, name: 'Dispatch', role: 'Planner' })
      await act('editWorker', { id: other, name: 'Shipping', role: 'Printer' })
      assert.equal(pending.state, 'sent')
      release.resolve()
      await until(() => p.messages.length === 2 && p.workers.every((w) => !w.run), 'paused return trip')
      const [reply, ask] = p.messages
      const [original, peer] = p.workers
      assert.equal(ask.id, pending.id)
      assert.deepEqual(JSON.parse(requests[3].input.at(-1).output), { message: reply.id })
      assert.deepEqual(
        [reply.to, reply.from, reply.replyTo, reply.resume, reply.text],
        [shipping, packing, ask.id, task, answer],
      )
      const inspect = () => view().messages.find((m) => m.id === reply.id)
      assert.match(inspect().resumeVersion, /^[a-f0-9]{64}$/)
      p = await restart()
      await act('sync', { id: packing })
      const stale = inspect()
      assert.equal(stale.state, 'sent')
      assert.match(stale.resumeVersion, /^[a-f0-9]{64}$/)
      assert.equal(inspect().resumeVersion, stale.resumeVersion)
      assert.equal(savedProject().messages[0].resumeVersion, undefined)
      // Another tab cycles the project pause while the original asker stays paused.
      await act('pause', { paused: true, expectedRevision: 0 })
      await act('pause', { paused: false, expectedRevision: 1 })
      const fields = { worker: shipping, id: reply.id, expectedVersion: stale.resumeVersion }
      await assert.rejects(act('resumeRecipient', fields), /changed/)
      assert.equal(p.workers[0].queuePaused, true)
      assert.equal(requests.length, 4)
      assert.equal(turns.length, 2)
      const current = { ...fields, key: id(), expectedVersion: inspect().resumeVersion }
      assert.notEqual(current.expectedVersion, stale.resumeVersion)
      assert.equal(await act('resumeRecipient', current), shipping)
      await until(() => p.tasks[0].status === 'completed' && !p.workers[0].run, 'the original task to finish')
      assert.equal(inspect().resumeVersion, undefined)
      await act('pauseWorker', { worker: shipping, paused: true, expectedRevision: 2 })
      assert.equal(await act('resumeRecipient', current), shipping)
      assert.equal(p.workers[0].queuePaused, true)
      await disconnect()
      const saved = savedProject()
      const [first, last] = saved.tasks[0].attempts
      assert.equal(saved.tasks[0].result, '4 boxes.')
      assert.equal(saved.tasks[0].attempts.length, 2)
      assert.deepEqual(
        saved.messages.map((m) => m.id),
        [reply.id, ask.id],
      )
      assert.deepEqual(
        saved.workers[1].chat
          .filter((row) => row.text.includes(question))
          .map((row) => [row.role, row.id, row.text]),
        [['peer', ask.id, delivered]],
      )
      assert.deepEqual(
        saved.workers.map((w) => [w.id, w.name]),
        [
          [shipping, 'Dispatch'],
          [packing, 'Packing'],
          [other, 'Shipping'],
        ],
      )
      assert.ok(!saved.workers[2].codex)
      assert.deepEqual(calls, ['relay_send', 'relay_send'])
      assert.equal(saved.messages[0].attempt, last.id)
      assert.ok(saved.messages[0].receivedAt)
      assert.deepEqual(turns, [
        [original.codex, first.turn],
        [peer.codex, ask.attempts[0].turn],
        [original.codex, last.turn],
      ])
      assert.equal(requests.length, 5)
      assert.equal(activeMarker(requests[4].input).attempt, last.id)
      const resumed = userText(requests[4].input)
      assert.ok(resumed.at(-1).startsWith('Relay message from Packing (ID ' + reply.id + ')'))
      assert.equal(resumed.join('\n').split(answer).length - 1, 1)
    } finally {
      release.resolve()
      await close()
    }
  },
)

test(
  'a later peer answer invalidates a paused queue review and both answers resume one task after restart',
  { timeout: 20000 },
  async (t) => {
    const assignment = 'How many boxes will hold today’s order?'
    const countQuestion = 'How many items are in the order?'
    const countAnswer = 'The order contains 48 items.'
    const { root, c, requests } = await isolated(t, ({ input }, n) => {
      const user = userText(input).at(-1)
      if (n === 1) {
        assert.equal(user, assignment)
        return [
          tool('relay_send', { to: 'Packing', kind: 'question', text: question }),
          tool('relay_send', { to: 'Orders', kind: 'question', text: countQuestion }),
        ]
      }
      if (n === 2) return 'Waiting for order quantity and box size.'
      if (n === 3) {
        assert.ok(user.endsWith(countQuestion))
        return countAnswer
      }
      if (n === 4) {
        assert.ok(user.endsWith(question))
        return answer
      }
      assert.equal(n, 5, 'Unexpected extra request')
      assert.ok(userText(input).includes(assignment))
      assert.match(user, /Relay message from Orders .*48 items.*Relay message from Packing .*12 items/s)
      const items = user.match(/contains (\d+) items/)[1]
      const size = user.match(/(\d+) items per box/)[1]
      return Math.ceil(items / size) + ' boxes.'
    })
    const { act, view, turns, restart, savedProject, disconnect, close, project } = warehouse(root, c)
    try {
      let p = project
      const shipping = await act('worker', { name: 'Shipping', role: 'Planner' })
      const packing = await act('worker', { name: 'Packing', role: 'Specialist' })
      const orders = await act('worker', { name: 'Orders', role: 'Specialist' })
      const pause = (worker, paused, expectedRevision) =>
        act('pauseWorker', { worker, paused, expectedRevision })
      const receipt = (key) => view().messages.find((m) => m.id === key)
      const queue = () => view().workers.find((w) => w.id === shipping).resumeQueue
      const idle = () => p.workers.every((w) => !w.run)
      await pause(packing, true, 0)
      await pause(orders, true, 0)
      const task = await act('task', { worker: shipping, title: assignment })
      await until(() => p.tasks[0].status === 'waiting' && idle(), 'Shipping to wait for both peers')
      await pause(shipping, true, 0)
      // Answer in reverse question order to check that the batch follows arrival order.
      await pause(orders, false, 1)
      await until(() => p.messages.length === 3 && idle(), 'the order quantity')
      const first = p.messages[0]
      assert.deepEqual(
        [first.resume, first.from, first.to, first.text],
        [task, orders, shipping, countAnswer],
      )
      assert.equal(receipt(first.id).resumeVersion, undefined)
      // This reply cannot resume a still-waiting task. Review another receipt on the same queue.
      const note = await act('message', { to: shipping, kind: 'message', text: 'Check dispatch time.' })
      const stale = receipt(note).resumeVersion
      assert.match(stale, /^[a-f0-9]{64}$/)
      assert.deepEqual(queue().next, [note])
      await pause(packing, false, 1)
      await until(() => p.messages.length === 5 && idle(), 'the box size')
      const second = p.messages[0]
      assert.deepEqual(
        [second.resume, second.from, second.to, second.text],
        [task, packing, shipping, answer],
      )
      const ids = [first.id, second.id]
      assert.deepEqual(queue().next, ids)
      assert.match(receipt(note).resumeVersion, /^[a-f0-9]{64}$/)
      assert.notEqual(receipt(note).resumeVersion, stale)
      await assert.rejects(
        act('resumeRecipient', { worker: shipping, id: note, expectedVersion: stale }),
        /changed/,
      )
      assert.equal(p.workers[0].queuePaused, true)
      await act('withdrawMessage', { id: note, expectedVersion: receipt(note).withdrawalVersion })
      const reviewed = { tasks: [task], messages: ids, deferred: [], next: ids }
      assert.deepEqual(queue(), reviewed)
      assert.equal(savedProject().workers[0].resumeQueue, undefined)
      p = await restart()
      assert.deepEqual(queue(), reviewed)
      assert.equal(turns.length, 3)
      assert.equal(requests.length, 4)
      const current = {
        key: id(),
        worker: shipping,
        id: second.id,
        expectedVersion: receipt(second.id).resumeVersion,
      }
      assert.match(current.expectedVersion, /^[a-f0-9]{64}$/)
      assert.equal(await act('resumeRecipient', current), shipping)
      await until(() => p.tasks[0].status === 'completed' && idle(), 'one batch to finish')
      await pause(shipping, true, 2)
      assert.equal(await act('resumeRecipient', current), shipping)
      assert.equal(p.workers[0].queuePaused, true)
      await disconnect()
      const saved = savedProject()
      assert.deepEqual(
        saved.tasks.map((t) => t.id),
        [task],
      )
      assert.equal(saved.tasks[0].result, '4 boxes.')
      assert.equal(saved.tasks[0].attempts.length, 2)
      const [initial, resumed] = saved.tasks[0].attempts
      assert.deepEqual(resumed.deliveries, ids)
      const [original, packer, counter] = saved.workers
      const ask = (reply) => saved.messages.find((m) => m.id === reply.replyTo)
      assert.deepEqual(turns, [
        [original.codex, initial.turn],
        [counter.codex, ask(first).attempts[0].turn],
        [packer.codex, ask(second).attempts[0].turn],
        [original.codex, resumed.turn],
      ])
      assert.equal(requests.length, 5)
      assert.equal(activeMarker(requests[4].input).attempt, resumed.id)
      const prompt = userText(requests[4].input).join('\n')
      assert.ok(!prompt.includes('Check dispatch time.'))
      const replies = saved.messages.filter((m) => m.resume === task).reverse()
      assert.deepEqual(
        replies.map((m) => m.id),
        ids,
      )
      for (const reply of replies) {
        assert.equal(reply.attempt, resumed.id)
        assert.ok(reply.receivedAt)
        assert.equal(prompt.split(reply.id).length - 1, 1)
        assert.equal(prompt.split(reply.text).length - 1, 1)
      }
    } finally {
      await close()
    }
  },
)

test(
  'resuming from a later task after cold restart respects an earlier edit and releases the queue once',
  { timeout: 20000 },
  async (t) => {
    const goals = ['Count 6 boxes of 8 items.', 'Count 3 boxes of 5 items.']
    const initial = 'Count 2 boxes of 7 items.'
    const { root, c, requests } = await isolated(t, ({ input }, n) => {
      const prompt = userText(input).at(-1)
      assert.equal(prompt, goals[n - 1])
      const [, boxes, size] = prompt.match(/^Count (\d+) boxes of (\d+) items\.$/)
      return boxes * size + ' items.'
    })
    const { act, view, turns, restart, savedProject, disconnect, close } = warehouse(root, c)
    try {
      const worker = await act('worker', { name: 'Packing', role: 'Specialist' })
      await act('pauseWorker', { worker, paused: true, expectedRevision: 0 })
      const first = await act('task', { worker, title: initial })
      const second = await act('task', { worker, title: goals[1] })
      const p = await restart()
      const version = (key) => view().tasks.find((t) => t.id === key).resumeQueueVersion
      const stale = version(second)
      assert.match(stale, /^[a-f0-9]{64}$/)
      assert.equal(savedProject().tasks[1].resumeQueueVersion, undefined)
      await act('editTask', { worker, id: first, title: goals[0] })
      const resume = (expectedVersion) => act('resumeTaskQueue', { worker, id: second, expectedVersion })
      await assert.rejects(resume(stale), /changed/)
      const other = version(first)
      assert.match(other, /^[a-f0-9]{64}$/)
      await assert.rejects(resume(other), /changed/)
      const current = { key: id(), worker, id: second, expectedVersion: version(second) }
      assert.match(current.expectedVersion, /^[a-f0-9]{64}$/)
      assert.notEqual(current.expectedVersion, stale)
      assert.deepEqual(view().workers[0].resumeQueue.tasks, [first, second])
      assert.equal(p.workers[0].queuePaused, true)
      assert.equal(turns.length, 0)
      assert.equal(requests.length, 0)

      assert.equal(await act('resumeTaskQueue', current), worker)
      await until(
        () => p.tasks.every((t) => t.status === 'completed') && !p.workers[0].run,
        'both queued assignments',
      )
      assert.equal(version(second), undefined)
      await act('pauseWorker', { worker, paused: true, expectedRevision: 2 })
      assert.equal(await act('resumeTaskQueue', current), worker)
      await disconnect()
      const saved = savedProject()
      assert.equal(saved.workers[0].queuePaused, true)
      assert.deepEqual(
        saved.tasks.map((t) => [t.id, t.result, t.attempts.length]),
        [
          [first, '48 items.', 1],
          [second, '15 items.', 1],
        ],
      )
      assert.deepEqual(
        turns,
        saved.tasks.map((t) => [saved.workers[0].codex, t.attempts[0].turn]),
      )
      assert.equal(requests.length, 2)
      for (const [i, { input }] of requests.entries()) {
        const marker = activeMarker(input)
        assert.equal(marker.task, saved.tasks[i].id)
        assert.equal(marker.attempt, saved.tasks[i].attempts[0].id)
        // The installed CLI injects its own environment block as user content.
        const prompts = userText(input).filter(
          (text) => !/^<environment_context>[\s\S]*<\/environment_context>$/.test(text),
        )
        assert.deepEqual(prompts, goals.slice(0, i + 1))
        const wire = JSON.stringify(input)
        for (const value of [initial, stale, other, current.key, current.expectedVersion, 'resumeTaskQueue'])
          assert.ok(!wire.includes(value))
      }
    } finally {
      await close()
    }
  },
)
