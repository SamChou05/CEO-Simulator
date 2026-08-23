// Optional, installed app-server against an isolated home and loopback model.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { Codex, input } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'

function workspace(t, c, root) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const relay = new Coordinator(db, c)
  const p = makeProject('Local', root, 'main')
  relay.projects.push(p)
  const act = (type, data) => relay.action({ project: p.id, key: id(), type, ...data })
  return { relay, p, act }
}

test('foreign turn on the attached app-server receives no Relay input', { timeout: 20000 }, async (t) => {
  const gate = Promise.withResolvers()
  const { c, root, requests } = await isolated(t, async (_, n) => {
    if (n === 2) await gate.promise
    return 'Answer ' + n
  })
  const { relay, p, act } = workspace(t, c, root)
  const worker = await act('worker', { name: 'Ada', role: 'Developer' })
  await act('task', { worker, title: 'Warm up this attachment' })
  await until(() => p.tasks[0].status === 'completed', 'Relay warmup')
  const threadId = p.workers[0].codex
  assert.ok(relay.loaded.has(threadId))
  const ended = new Set()
  c.on('event', ({ method, params }) => {
    if (method === 'turn/completed') ended.add(params.turn.id)
  })
  const { turn } = await c.rpc('turn/start', { threadId, input: input('Foreign work') })
  const title = 'Private assignment'
  let key
  try {
    await until(() => requests.length === 2, 'foreign model call')
    key = await act('task', { worker, title })
    await until(() => p.issues.length || p.workers[0].run?.turn, 'busy check')
    assert.match(p.issues[0]?.reason ?? '', /busy/i)
    assert.equal(p.tasks.find((t) => t.id === key).status, 'failed')
  } finally {
    gate.resolve()
  }
  await until(() => ended.has(turn.id), 'foreign completion')
  const history = await c.history(threadId)
  assert.equal(history.at(-1).id, turn.id)
  assert.doesNotMatch(JSON.stringify(history), /Private assignment/)
  assert.equal(requests.length, 2)
  await act('resume', { id: key })
  const task = p.tasks.find((t) => t.id === key)
  await until(() => task.status === 'completed', 'explicit recovery')
  assert.notEqual(task.attempts.at(-1).turn, turn.id)
  assert.equal(task.result, 'Answer 3')
  assert.equal(requests.length, 3)
})

test(
  'separate app-server respects a writer lock after importing apparently inactive history',
  { timeout: 20000 },
  async (t) => {
    const gate = Promise.withResolvers()
    const { c, threadId, requests, root } = await isolated(t, async (_, n) => {
      if (n === 2) await gate.promise
      return 'OK'
    })
    const other = new Codex()
    const ended = new Set()
    c.on('event', ({ method, params }) => {
      if (method === 'turn/completed') ended.add(params.turn.id)
    })
    try {
      await other.connect()
      const initial = await c.rpc('turn/start', { threadId, input: input('Save history') })
      await until(() => ended.has(initial.turn.id), 'initial history')
      await c.rpc('turn/start', { threadId, input: input('Held active') })
      await until(() => requests.length === 2, 'first writer')
      const { p, act } = workspace(t, other, root)
      const worker = await act('worker', { name: 'Ben', role: 'Review', importId: threadId })
      await act('task', { worker, title: 'Must not dispatch' })
      await until(() => p.issues.length || p.workers[0].run?.turn, 'writer lock')
      assert.match(p.issues[0]?.reason ?? '', /active writer|busy/i)
      assert.equal(p.tasks[0].attempts[0].turn, undefined)
      assert.equal(requests.length, 2)
    } finally {
      gate.resolve()
      if (other.proc) {
        const exit = once(other.proc, 'exit')
        other.close()
        await exit
      }
    }
  },
)
