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

test(
  'a paused peer reply resumes the original native thread once from its current receipt after restart',
  { timeout: 20000 },
  async (t) => {
    const { root, c, requests } = await isolated(t, ({ input }, n) => {
      const user = userText(input).at(-1)
      if (n === 1) {
        assert.equal(user, goal)
        return tool('relay_send', { to: 'Packing', kind: 'question', text: question })
      }
      if (n === 2) return 'Waiting for the box size.'
      if (n === 3) {
        assert.match(user, /^Relay question from Shipping /)
        assert.ok(user.endsWith(question))
        return answer
      }
      if (n === 4) {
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
    const path = join(root, 'trial.sqlite')
    let client = c,
      db = new Store(path),
      relay
    db.save(makeProject('Warehouse', root, 'main'))
    const turns = []
    const boot = () => {
      client.on('event', ({ method, params }) => {
        if (method === 'turn/started') turns.push([params.threadId, params.turn.id])
      })
      relay = new Coordinator(db, client)
      return relay.projects[0]
    }
    try {
      let p = boot()
      const act = (type, fields) => relay.action({ type, key: id(), project: p.id, ...fields })
      const shipping = await act('worker', { name: 'Shipping', role: 'Planner' })
      const packing = await act('worker', { name: 'Packing', role: 'Specialist' })
      // Hold the question until the original turn ends, then hold its answer.
      await act('pauseWorker', { worker: packing, paused: true, expectedRevision: 0 })
      const task = await act('task', { worker: shipping, title: goal })
      await until(() => p.tasks[0].status === 'waiting' && !p.workers[0].run, 'Shipping to wait')
      await act('pauseWorker', { worker: shipping, paused: true, expectedRevision: 0 })
      await act('pauseWorker', { worker: packing, paused: false, expectedRevision: 1 })
      await until(() => p.messages.length === 2 && p.workers.every((w) => !w.run), 'paused return trip')
      const [reply, ask] = p.messages
      const [original, peer] = p.workers
      assert.deepEqual(
        [reply.to, reply.from, reply.replyTo, reply.resume, reply.text],
        [shipping, packing, ask.id, task, answer],
      )
      const inspect = () => relay.snapshot().projects[0].messages.find((m) => m.id === reply.id)
      assert.match(inspect().resumeVersion, /^[a-f0-9]{64}$/)
      await stop(client)
      db.close()
      db = new Store(path)
      client = new Codex()
      await client.connect()
      p = boot()
      const stale = inspect()
      assert.equal(stale.state, 'sent')
      assert.match(stale.resumeVersion, /^[a-f0-9]{64}$/)
      assert.equal(inspect().resumeVersion, stale.resumeVersion)
      assert.equal(db.load()[0].messages[0].resumeVersion, undefined)
      // Another tab cycles the project pause while Shipping stays paused.
      await act('pause', { paused: true, expectedRevision: 0 })
      await act('pause', { paused: false, expectedRevision: 1 })
      const fields = { worker: shipping, id: reply.id, expectedVersion: stale.resumeVersion }
      await assert.rejects(act('resumeRecipient', fields), /changed/)
      assert.equal(p.workers[0].queuePaused, true)
      assert.equal(requests.length, 3)
      assert.equal(turns.length, 2)
      const current = { ...fields, key: id(), expectedVersion: inspect().resumeVersion }
      assert.notEqual(current.expectedVersion, stale.resumeVersion)
      assert.equal(await act('resumeRecipient', current), shipping)
      await until(() => p.tasks[0].status === 'completed' && !p.workers[0].run, 'the original task to finish')
      assert.equal(inspect().resumeVersion, undefined)
      await act('pauseWorker', { worker: shipping, paused: true, expectedRevision: 2 })
      assert.equal(await act('resumeRecipient', current), shipping)
      assert.equal(p.workers[0].queuePaused, true)
      await stop(client)
      const [saved] = db.load()
      const [first, last] = saved.tasks[0].attempts
      assert.equal(saved.tasks[0].result, '4 boxes.')
      assert.equal(saved.tasks[0].attempts.length, 2)
      assert.equal(saved.messages[0].id, reply.id)
      assert.equal(saved.messages[0].attempt, last.id)
      assert.ok(saved.messages[0].receivedAt)
      assert.deepEqual(turns, [
        [original.codex, first.turn],
        [peer.codex, ask.attempts[0].turn],
        [original.codex, last.turn],
      ])
      assert.equal(requests.length, 4)
      assert.equal(activeMarker(requests[3].input).attempt, last.id)
      const resumed = userText(requests[3].input)
      assert.ok(resumed.at(-1).startsWith('Relay message from Packing (ID ' + reply.id + ')'))
      assert.equal(resumed.join('\n').split(answer).length - 1, 1)
    } finally {
      await stop(client)
      db.close()
    }
  },
)
