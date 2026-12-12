// Run with node --test test/codex-receipt.integration.mjs
import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { providerGroup } from './helpers/context-groups.mjs'

function output(body, call) {
  const item = body.input.find((i) => i.type === 'function_call_output' && i.call_id === 'call_' + call)
  assert.ok(item, 'Missing tool response for call ' + call)
  return JSON.parse(item.output)
}

test(
  'Codex follows a deferred handoff from send through acknowledgment without an extra turn or private content',
  { timeout: 20000 },
  async (t) => {
    const handoff = {
      kind: 'handoff',
      text: 'Use the new HANDOFF_ONLY API',
      files: 'FILES_ONLY.ts',
      remaining: 'Check REMAINING_ONLY',
    }
    const result = 'Private ACK_ONLY details'
    let refs
    const { c, root, requests } = await isolated(t, (body, n) => {
      if (n === 1) return tool('relay_send', { ...handoff, to: 'Reader', defer: true })
      // The sender gets the ID only from its own actual CLI history on both turns.
      if (n === 2 || n === 6) return tool('relay_receipt', { id: output(body, 1).message })
      if (n === 3) return 'Handoff queued.'
      if (n === 4) {
        const parts = body.input
          .filter((i) => i.role === 'user')
          .flatMap((i) => i.content.map((part) => part.text))
        refs = JSON.parse(providerGroup(parts, 'relayDeferred'))
        return tool('relay_ack', { id: refs[0].id, result })
      }
      if (n === 5) return 'Checked READER_ONLY compatibility.'
      if (n === 7) return 'Confirmed.'
      throw new Error('Unexpected model request')
    })
    const turns = []
    const calls = []
    c.on('event', ({ method, params }) => {
      if (method === 'turn/started') turns.push(params.threadId)
      if (method === 'item/completed' && params.item.type === 'dynamicToolCall')
        calls.push([params.item.tool, params.item.success])
    })
    const db = new Store(':memory:')
    t.after(() => db.close())
    db.save(makeProject('Receipts', root, 'main'))
    // Observe the durable receipt before the coordinator handles the acknowledgment.
    let beforeAck
    c.on('request', ({ params }) => {
      if (params?.tool === 'relay_ack') beforeAck = db.load()[0].messages[0]
    })
    const relay = new Coordinator(db, c)
    const [p] = relay.projects
    const act = (type, data) => relay.action({ type, key: id(), project: p.id, ...data })
    const writer = await act('worker', { name: 'Writer', role: 'Backend' })
    const reader = await act('worker', { name: 'Reader', role: 'Reviewer' })
    const assign = async (worker, title) => {
      const key = await act('task', { worker, title })
      const task = p.tasks.find((x) => x.id === key)
      await until(() => task.status === 'completed' || p.issues.some((i) => !i.closed), title)
      assert.equal(task.status, 'completed', p.issues[0]?.reason)
      return task.attempts[0]
    }
    await assign(writer, 'Hand off the API')
    const source = p.workers.find((w) => w.id === writer).codex
    assert.deepEqual(turns, [source])
    assert.equal(requests.length, 3)
    const schema = requests[0].tools.find((x) => x.name === 'relay_receipt').parameters
    assert.deepEqual(schema.required, ['id'])
    assert.equal(schema.properties.id.type, 'string')
    const [m] = p.messages
    assert.equal(m.state, 'sent')
    assert.equal(m.attempt, undefined)
    assert.deepEqual(output(requests[1], 1), { message: m.id })
    const sent = output(requests[2], 2)
    assert.deepEqual(sent, { id: m.id, kind: 'handoff', state: 'sent', sentAt: m.at, deferred: true })

    const attempt = await assign(reader, 'Check compatibility')
    assert.deepEqual(refs, [{ ...handoff, id: m.id, from: 'Writer' }])
    assert.deepEqual(attempt.deferred, [m.id])
    assert.equal(m.attempt, attempt.id)
    assert.equal(beforeAck.id, m.id)
    assert.equal(beforeAck.state, 'received')
    assert.equal(beforeAck.receivedAt, m.receivedAt)
    assert.equal(m.state, 'acted')
    assert.equal(m.result, result)
    assert.ok(m.at <= m.receivedAt && m.receivedAt <= m.actedAt)
    assert.equal(requests.length, 5)

    const stopped = once(c, 'offline')
    c.close()
    await stopped
    await c.connect()
    await assign(writer, 'Check the handoff status')
    const recipient = p.workers.find((w) => w.id === reader).codex
    assert.deepEqual(turns, [source, recipient, source])
    assert.equal(requests.length, 7)
    assert.equal(p.messages.length, 1)
    assert.deepEqual(calls, [
      ['relay_send', true],
      ['relay_receipt', true],
      ['relay_ack', true],
      ['relay_receipt', true],
    ])
    assert.deepEqual(output(requests[6], 6), {
      ...sent,
      state: 'acted',
      receivedAt: m.receivedAt,
      actedAt: m.actedAt,
    })
    assert.doesNotMatch(JSON.stringify(requests.slice(5)), /ACK_ONLY|READER_ONLY/)
    const reads = db.history(p).filter((event) => event.kind === 'receipt')
    assert.equal(reads.length, 2)
    assert.ok(reads.every((e) => e.worker === writer && e.ref === m.id))
    assert.doesNotMatch(JSON.stringify(reads), /_ONLY/)
  },
)
