import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { input, toolResult, contextEntries } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'

test(
  'installed Codex forks through a selected reply without sending or inheriting any later turn',
  { timeout: 30000 },
  async (t) => {
    const {
      c: client,
      root,
      threadId,
      requests,
    } = await isolated(t, (_, n) => (n === 1 ? tool('relay_team', {}) : 'Identical answer'))
    const turns = [],
      replies = []
    client.on('event', ({ method, params }) => {
      if (method === 'turn/completed') turns.push(params.turn.id)
      if (method === 'item/completed' && params.item.type === 'agentMessage') replies.push(params.item)
    })
    const roster = (packet) => client.answer(packet.id, toolResult({ team: ['A'] }))
    client.on('request', roster)
    for (let n = 1; n <= 3; n++) {
      await client.rpc('turn/start', {
        threadId,
        input: input('PROMPT_' + n),
        clientUserMessageId: id(),
        additionalContext: contextEntries('EXTRA_' + n),
      })
      await until(() => turns.length === n, 'source turn ' + n)
    }
    client.off('request', roster)
    const original = await client.history(threadId)
    assert.deepEqual(
      original.map((turn) => turn.id),
      turns,
    )
    assert.deepEqual(
      original.map((turn) => turn.items.at(-1)),
      replies,
    )
    assert.ok(replies.every((row) => row.phase === 'final_answer'))
    assert.equal(new Set(replies.map((row) => row.id)).size, 3)
    assert.equal(requests.length, 4)

    const db = new Store(':memory:')
    t.after(() => db.close())
    db.save(makeProject('Fixture', root, 'main'))
    const c = new Coordinator(db, client)
    const [p] = c.projects
    const act = (type, args) => c.action({ type, key: id(), project: p.id, ...args })
    const source = await act('worker', { name: 'Source', role: 'Author', importId: threadId })
    const [w] = p.workers
    const selected = replies[1]
    const digest = createHash('sha256').update(JSON.stringify(selected.text)).digest('hex')
    const action = {
      key: id(),
      name: 'Alternative',
      role: 'Reviewer',
      fork: source,
      forkPoint: { item: selected.id, digest },
    }
    const target = await act('worker', action)
    assert.equal(await act('worker', action), target)
    const child = p.workers.find((row) => row.id === target)
    assert.equal(child.imported, true)
    assert.deepEqual(child.forkPoint, {
      worker: source,
      item: selected.id,
      turn: turns[1],
      digest,
      at: original[1].completedAt * 1000,
    })
    assert.equal(child.chat.at(-1).id, selected.id)
    assert.ok(!child.chat.some((row) => row.id === replies[2].id))
    assert.equal(w.chat.at(-1).id, replies[2].id)
    assert.equal(p.workers.length, 2)
    assert.equal(p.tasks.length, 0)
    assert.equal(requests.length, 4)
    assert.deepEqual(await client.history(child.codex), original.slice(0, 2))
    assert.deepEqual(await client.history(threadId), original)
    assert.deepEqual(db.load()[0].workers[1].forkPoint, child.forkPoint)

    // Only this separate, explicit assignment should call the loopback model.
    const task = await act('task', { worker: target, title: 'Inspect branch' })
    await until(() => p.tasks.find((t) => t.id === task)?.status === 'completed', 'fork follow-up')
    assert.equal(requests.length, 5)
    const body = JSON.stringify(requests[4].input)
    assert.deepEqual(body.match(/PROMPT_\d/g), ['PROMPT_1', 'PROMPT_2'])
    assert.deepEqual(body.match(/EXTRA_\d/g), ['EXTRA_1', 'EXTRA_2'])
    assert.equal(body.match(/Identical answer/g).length, 2)
    assert.match(body, /Inspect branch/)
    assert.deepEqual(await client.history(threadId), original)
  },
)
