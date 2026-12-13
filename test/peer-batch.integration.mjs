// The installed CLI receives both calls in one scripted provider response.
// Neither call can rely on the other having been read by the model.
import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'

for (const order of ['team-first', 'send-first']) {
  test('renamed recipient with parallel roster and send · ' + order, { timeout: 20000 }, async (t) => {
    const block = Promise.withResolvers()
    const secret = 'Audit release notes for Friday'
    let chosen
    const msg = (to) => tool('relay_send', { to, kind: 'message', text: secret, defer: true })
    const { root, c, requests } = await isolated(t, (body, n) => {
      if (n === 1) return block.promise
      const outputs = body.input.filter((x) => x.type === 'function_call_output')
      if (n === 2) {
        assert.equal(outputs.length, 2)
        const roster = JSON.parse(outputs.find((row) => row.output.includes('"team"')).output)
        assert.ok(outputs.some((row) => row.output.includes('recipient changed')))
        const docs = roster.team.find((w) => w.name === 'Documentation')
        chosen = docs.id
        assert.ok(chosen)
        return msg(chosen)
      }
      if (n === 3) {
        assert.ok(JSON.parse(outputs.at(-1).output).message)
        return 'Message is queued.'
      }
      throw Error('unexpected extra request')
    })
    const db = new Store(join(root, '.git', 'test.sqlite'))
    t.after(() => db.close())
    db.save(makeProject('Fleet', root, 'main'))
    const relay = new Coordinator(db, c)
    const [p] = relay.projects
    const act = (type, fields) => relay.action({ type, project: p.id, key: id(), ...fields })
    const starts = [],
      calls = []
    c.on('event', ({ method, params: q }) => {
      if (method === 'turn/started') starts.push(q.threadId)
      if (method === 'item/completed' && q.item.type === 'dynamicToolCall')
        calls.push([q.item.tool, q.item.success])
    })
    const author = await act('worker', { name: 'Developer', role: 'Engineer' })
    const origin = await act('worker', { name: 'Docs', role: 'Writer' })
    const other = await act('worker', { name: 'Tests', role: 'QA' })
    const task = await act('task', { worker: author, title: 'Prepare release' })
    await until(() => requests.length === 1, 'provider request')
    await act('editWorker', { id: origin, name: 'Documentation', role: 'Writer' })
    await act('editWorker', { id: other, name: 'Docs', role: 'QA' })
    const batch = [tool('relay_team', { rosterOnly: true }), msg('Docs')]
    block.resolve(order === 'team-first' ? batch : batch.reverse())
    await until(() => p.workers.every((w) => !w.run), 'completed')
    assert.equal(p.tasks.find((t) => t.id === task).status, 'completed')
    assert.equal(chosen, origin)
    assert.equal(starts.length, 1)
    assert.equal(requests.length, 3)
    const sent = [{ from: author, to: origin, text: secret, state: 'sent', defer: true }]
    const messages = (project) =>
      project.messages.map(({ from, to, text, state, defer }) => ({ from, to, text, state, defer }))
    assert.deepEqual(messages(p), sent)
    assert.deepEqual(messages(db.load()[0]), sent)
    assert.equal(calls.filter(([n, s]) => n === 'relay_send' && s === false).length, 1)
    assert.equal(calls.filter(([n, s]) => n === 'relay_send' && s === true).length, 1)
    assert.ok(!JSON.stringify(p.workers.find((w) => w.id === other)).includes(secret))
  })
}
