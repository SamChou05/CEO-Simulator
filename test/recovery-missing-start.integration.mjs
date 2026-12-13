// Installed Codex, disposable home and scripted loopback only.
// Run with node --test test/recovery-missing-start.integration.mjs
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { input } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'

for (const mode of ['unique', 'missing', 'duplicate']) {
  test('cold missing start receipt · ' + mode + ' client ID', { timeout: 20_000 }, async (t) => {
    const title = 'Review the packaging list.'
    const { c, root, requests } = await isolated(t, () => 'PRIVATE_RESULT')
    const file = join(root, 'relay.sqlite')
    let store = new Store(file)
    t.after(() => store.close())
    store.save(makeProject('Diagnostics', root, 'main'))
    const first = new Coordinator(store, c)
    const project = first.projects[0].id
    const worker = await first.action({ type: 'worker', project, key: id(), name: 'QA', role: 'Reviewer' })
    const assign = () => first.action({ type: 'task', project, key: id(), worker, title })
    const finished = []
    c.on('event', ({ method, params }) => {
      if (method === 'turn/completed') finished.push(params.turn.id)
    })
    const one = await assign()
    await until(
      () => first.projects[0].tasks.find((x) => x.id === one).status === 'completed',
      'first assignment',
    )

    // Suppress just the second start receipt. Relay buffers the native events
    // while Codex runs the same text to completion under a different client ID.
    const rpc = c.rpc.bind(c)
    let lost
    const calls = []
    t.mock.method(c, 'rpc', async (method, params) => {
      calls.push(method)
      if (method !== 'turn/start' || lost) return rpc(method, params)
      const sent = mode === 'missing' ? { ...params, clientUserMessageId: id() } : params
      lost = (await rpc(method, sent)).turn.id
      return new Promise(() => {})
    })
    const task = await assign()
    await until(() => lost && finished.includes(lost), 'native completion before crash')
    const [p] = store.load()
    const { key: attempt } = p.workers[0].run
    const threadId = p.workers[0].codex
    if (mode === 'duplicate') {
      // Independent synthetic writer, outside Relay. Codex allows a repeated
      // client ID, so even a completed match is not conclusive here.
      const { turn } = await rpc('turn/start', {
        threadId,
        clientUserMessageId: attempt,
        input: input(title),
      })
      await until(() => finished.includes(turn.id), 'deliberate collision')
    }

    for (const channel of ['ready', 'offline', 'event', 'request']) c.removeAllListeners(channel)
    const offline = once(c, 'offline')
    c.close()
    await offline
    store.close()
    store = new Store(file)
    await c.connect()
    const restored = new Coordinator(store, c)
    const before = store.load()[0]
    const interrupted = before.tasks.find((x) => x.id === task)
    assert.equal(interrupted.status, 'interrupted')
    assert.equal(interrupted.attempts.length, 1)
    const [run] = interrupted.attempts
    assert.equal(run.id, attempt)
    assert.equal(run.recovery.thread, threadId)
    assert.equal(run.turn, undefined)
    assert.equal(before.usage.roots['task:' + task].total, 1)
    const current = structuredClone(restored.projects[0])
    const start = calls.length
    const report = await restored.action({ type: 'readRecovery', project, key: id(), worker, task, attempt })
    assert.ok(calls.slice(start).every((m) => ['thread/read', 'thread/turns/list'].includes(m)))
    assert.equal(calls.filter((m) => m === 'turn/start').length, 1)
    assert.deepEqual(restored.projects[0], current)
    assert.deepEqual(store.load()[0], before)
    assert.equal(report.state, 'unknown')
    assert.equal(report.turn, undefined)
    assert.equal(report.reply, undefined)
    assert.deepEqual(report.files ?? [], [])
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE_RESULT|packaging list/)

    // Check the actual cold full page independently, without resuming a thread.
    const page = await rpc('thread/turns/list', {
      threadId,
      itemsView: 'full',
      sortDirection: 'asc',
      limit: 10,
    })
    assert.equal(page.nextCursor, null)
    assert.deepEqual(
      page.data.map((row) => row.id),
      finished,
    )
    assert.equal(requests.length, mode === 'duplicate' ? 3 : 2)
    assert.equal(finished.length, requests.length)
    const clientIds = page.data.map(({ itemsView, status, items }) => {
      assert.equal(itemsView, 'full')
      assert.equal(status, 'completed')
      assert.equal(items[0].type, 'userMessage')
      assert.deepEqual(items[0].content, input(title))
      assert.notEqual(items[0].id, items[0].clientId)
      return items[0].clientId
    })
    assert.equal(clientIds[0], before.tasks.find((x) => x.id === one).attempts[0].id)
    assert.notEqual(clientIds[0], attempt)
    assert.equal(
      clientIds.filter((id) => id === attempt).length,
      { unique: 1, missing: 0, duplicate: 2 }[mode],
    )
    assert.equal(report.startMatch, mode === 'unique' ? 'completed' : undefined)
    assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(report)), 'startMatch'), mode === 'unique')
  })
}
