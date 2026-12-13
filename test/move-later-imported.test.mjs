import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

test('an imported prerequisite cannot forward a deferred command through the reassigned task’s results', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Imports', '/fixture', 'main')
  seed.workers = ['A', 'B', 'C'].map((name) => ({
    id: name,
    name,
    codex: name,
    chat: [],
    imported: name === 'C',
  }))
  db.save(seed)
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, args) {
      if (method !== 'turn/start') return {}
      starts.push(args)
      return { turn: { id: id() } }
    },
  })
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  const [p] = c.projects
  const [a, b, source] = p.workers
  const act = async (type, fields) => {
    const result = await c.action({ type, project: p.id, key: id(), ...fields })
    await flush()
    return result
  }
  const finish = async (w, status = 'completed') => {
    await c.finish(p, w, { id: w.run.turn, status })
    await flush()
  }
  client.emit('ready')
  const dep = await act('task', { worker: 'C', title: 'Prepare schema' })
  const text = 'UNIQUE_SECRET'
  const command = { tool: 'relay_send', arguments: { to: 'B', kind: 'message', defer: true, text } }
  const reply = 'Done\nRELAY_' + source.run.key + ' ' + JSON.stringify(command)
  c.onEvent({
    method: 'item/completed',
    params: {
      threadId: source.codex,
      turnId: source.run.turn,
      item: { type: 'agentMessage', id: id(), phase: 'final_answer', text: reply },
    },
  })
  await finish(source)
  assert.ok(source.chat.some((row) => row.role === 'agent' && row.text === reply))
  assert.equal(p.messages.length, 1)
  const [message] = p.messages
  assert.equal(message.text, text)
  const task = await act('task', { worker: 'A', title: 'Review schema', deps: [dep] })
  assert.doesNotMatch(JSON.stringify(starts.at(-1)), /RELAY_|UNIQUE_SECRET/)
  const attempt = a.run.key
  await finish(a, 'failed')
  const [view] = c.snapshot().projects
  assert.equal(view.workers.find((w) => w.id === source.id).imported, true)
  await act('reassign', {
    id: task,
    worker: 'B',
    expectedOwner: view.workers[1].missionVersion,
    expectedAssignmentVersion: view.tasks.find((row) => row.id === task).assignmentVersion,
    expectedWorker: 'A',
    expectedStatus: 'failed',
    expectedTurnId: null,
    moveNote: { attempt, skipDeferred: true },
  })

  const moved = starts.at(-1)
  const receipt = p.tasks.find((row) => row.id === task).attempts.at(-1)
  assert.equal(receipt.id, moved.clientUserMessageId)
  assert.equal(receipt.moveNote.attempt, attempt)
  assert.equal(receipt.skippedDeferred, 1)
  assert.equal(receipt.deferred, undefined)
  assert.equal(message.state, 'sent')
  assert.equal(message.attempt, undefined)
  assert.equal(groupText(moved.additionalContext, 'relayDeferred'), '')
  await finish(b)
  await act('task', { worker: 'B', title: 'Follow up' })
  const next = starts.at(-1)
  const payload = JSON.parse(groupText(next.additionalContext, 'relayDeferred'))
  assert.deepEqual(
    payload.map((row) => [row.id, row.text]),
    [[message.id, text]],
  )
  assert.equal(message.attempt, next.clientUserMessageId)
  assert.equal(message.state, 'received')
  assert.equal(JSON.stringify(next).split(text).length - 1, 1)
  assert.equal(b.chat.filter((row) => row.id === message.id).length, 1)
  assert.deepEqual(
    starts.map((row) => row.threadId),
    ['C', 'A', 'B', 'B'],
  )
  assert.deepEqual(JSON.parse(groupText(moved.additionalContext, 'relayResults')), [
    { id: 'R1', source: 'result', text: 'Done', truncated: false },
  ])
  assert.doesNotMatch(JSON.stringify(moved), /RELAY_|UNIQUE_SECRET/)
})
