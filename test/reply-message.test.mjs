import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { replyAddress } from '../server/reply-address.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Team', '/fixture', 'main')
  project.paused = true
  project.workers = ['Rio', 'Scout', 'Scout'].map((name, skin) => ({
    id: id(),
    name,
    role: 'Developer',
    skin,
    chat: [],
    codex: 'thread-' + skin,
  }))
  const text = 'Fix 🛠️\r\n  the output'
  const original = 'Private prefix.\r\n' + text + '\nPrivate suffix.'
  project.workers[0].chat.push({ id: id(), text: original, role: 'agent', completedReply: true, at: 20 })
  db.save(project)
  const restart = () => new Coordinator(db, new EventEmitter())
  const relay = restart()
  const [p] = relay.projects
  const [sender, recipient] = p.workers
  const [reply] = sender.chat
  const start = original.indexOf(text)
  const source = {
    project: p.id,
    worker: sender.id,
    item: reply.id,
    start,
    end: start + text.length,
    digest: createHash('sha256').update(JSON.stringify(original)).digest('hex'),
  }
  const action = {
    type: 'message',
    project: p.id,
    key: id(),
    exactAddress: true,
    from: sender.id,
    to: recipient.id,
    kind: 'message',
    text,
    expectedReply: {
      sender: replyAddress(p, sender),
      recipient: replyAddress(p, recipient),
      at: reply.at,
      source,
    },
  }
  return { p, relay, restart, action, sender, recipient, reply }
}

test('a reviewed reply sends only the exact excerpt with developer attribution and a durable receipt', async (t) => {
  const { relay, restart, p, action, sender, reply } = fixture(t)
  sender.chat.push({ id: id(), text: 'A later unrelated row', role: 'user', at: 35 })
  assert.equal(await relay.action(action), action.key)
  const [message] = p.messages
  assert.equal(message.createdByUser, true)
  assert.deepEqual([message.from, message.to, message.text], [action.from, action.to, action.text])
  assert.equal(message.files, '')
  assert.doesNotMatch(JSON.stringify([p.messages, p.events, p.calls]), /Private|expectedReply|thread-|digest/)
  reply.text += 'changed after receipt'
  assert.equal(await relay.action(action), action.key)
  const next = restart()
  assert.equal(await next.action(action), action.key)
  await assert.rejects(next.action({ ...action, to: p.workers[2].id }), /another message/)
  await assert.rejects(next.action({ ...action, expectedReply: undefined }), /another message/)
  assert.equal(next.projects[0].messages.length, 1)
})

test('sharing an older reply never links or charges unrelated work that started during review', async (t) => {
  const { p, relay, action, sender, restart } = fixture(t)
  const task = { id: id(), title: 'Other work', worker: sender.id, status: 'working', deps: [], at: 40 }
  p.tasks.push(task)
  const { expectedReply, ...ordinary } = action
  for (const defer of [false, true]) {
    if (defer) task.status = 'blocked'
    const share = { ...action, key: id(), defer }
    const key = await relay.action(share)
    assert.equal(await relay.action(share), key)
    assert.equal(p.messages[0].task, undefined)
    assert.equal(p.messages[0].usageRoot, 'message:' + key)
    await assert.rejects(relay.action({ ...share, key: id(), expectedReply: { ...expectedReply, at: 0 } }))
    // Only an internal ticket for a verified excerpt can change attribution.
    await relay.action({ ...ordinary, key: id(), defer, reviewedReply: true })
    assert.equal(p.messages[0].task, task.id)
    assert.equal(p.messages[0].usageRoot, 'task:' + task.id)
  }
  const saved = restart().projects[0].messages
  assert.equal(saved.length, 4)
  assert.deepEqual(
    saved.map((m) => m.usageRoot),
    p.messages.map((m) => m.usageRoot),
  )
})

test('the coordinator rejects stale sources, profiles and ambiguous recipients at the write boundary', async (t) => {
  const { p, relay, action, sender, recipient, reply } = fixture(t)
  const reject = async (patch = {}) => {
    await assert.rejects(relay.action({ ...action, ...patch }))
    assert.equal(p.messages.length, 0)
    assert.equal(p.calls['action:' + action.key], undefined)
  }
  await reject({ text: 'a new passage' })
  await reject({ expectedReply: null })
  await reject({ expectedReply: { ...action.expectedReply, at: 21 } })
  await reject({ kind: 'question' })
  await reject({ files: 'private.ts' })
  await reject({ exactAddress: false })
  await reject({ from: p.workers[2].id })
  await reject({ to: p.workers[2].id })
  for (const [record, key, changed] of [
    [reply, 'text', reply.text + 'Changed outside the selected range'],
    [reply, 'completedReply', false],
    [reply, 'planningReply', true],
    [reply, 'role', 'user'],
    [sender, 'codex', 'replaced'],
    [sender, 'archived', true],
    [recipient, 'cwd', '/other'],
    [recipient, 'accountId', 'another'],
    [recipient, 'name', 'New owner'],
    [recipient, 'profileRevision', 8],
    [recipient, 'archived', true],
    [relay.client, 'accountChanged', true],
    [p, 'cwd', '/moved'],
  ]) {
    const before = record[key]
    record[key] = changed
    await reject()
    record[key] = before
  }
  sender.chat.push({ ...reply })
  await reject()
  sender.chat.pop()
  sender.chat.shift()
  await reject()
  sender.chat.unshift(reply)
  p.workers.splice(1, 1)
  await reject()
  p.workers.splice(1, 0, recipient)
  p.workers.push({ ...recipient, archived: true })
  await reject()
  p.workers.pop()
  assert.equal(await relay.action(action), action.key)
})
