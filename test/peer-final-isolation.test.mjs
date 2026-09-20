import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Peers', '/fixture', 'main')
  project.workers = ['A', 'B'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  db.save(project)
  const answers = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    answer: (key, result) => answers.push({ key, result }),
    rpc: async (method) => (method === 'turn/start' ? { turn: { id: id() } } : {}),
  })
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  const [p] = c.projects
  const [a, b] = p.workers
  client.emit('ready')
  const act = async (type, data) => {
    await c.action({ project: p.id, type, key: id(), ...data })
    await flush()
  }
  await act('task', { worker: a.id, title: 'Build API' })
  const { message } = c.agent(p, a, 'relay_send', { kind: 'question', to: b.id, text: 'Which field?' })
  await flush()
  const question = p.messages.find((m) => m.id === message)
  await c.finish(p, a, { id: a.run.turn, status: 'completed' })
  await flush()
  assert.equal(b.run.delivery, question.id)
  const ref = { threadId: b.codex, turnId: b.run.turn }
  const final = (text, overrides = {}, fields = {}) => {
    const item = { type: 'agentMessage', id: id(), phase: 'final_answer', text, ...fields }
    client.emit('event', {
      method: 'item/completed',
      params: { ...ref, ...overrides, item },
    })
    return item
  }
  const finish = async (items) => {
    await c.finish(p, b, { id: ref.turnId, status: 'completed', items })
    await flush()
  }
  function checkPrivate() {
    assert.equal(question.result, undefined)
    assert.equal(question.state, 'received')
    assert.ok(!p.messages.some((m) => m.replyTo === message))
    assert.ok(p.issues.some((i) => !i.closed && i.peerQuestion && i.message === message))
    assert.ok(!a.run)
  }
  return { client, p, b, ref, act, answers, final, finish, checkPrivate, question }
}

for (const [method, fields, answer] of [
  ['item/tool/requestUserInput', { questions: [{ id: 'region', question: 'Private region?' }] }, 'West'],
  [
    'item/tool/call',
    {
      tool: 'relay_decide',
      callId: 'decision',
      arguments: { question: 'Private region?', reason: 'Check deployment' },
    },
    'West',
  ],
  ['item/commandExecution/requestApproval', { command: 'pwd' }, 'Allow once'],
]) {
  test('dedicated peer question requires a linked answer after resolving ' + method, async (t) => {
    const { client, p, b, ref, act, answers, final, finish, checkPrivate } = await fixture(t)
    client.emit('request', { id: 42, method, params: { ...ref, ...fields } })
    await flush()
    const issue = p.issues.find((i) => i.request === 42)
    assert.ok(issue)
    await act('resolve', { id: issue.id, answer, answers: fields.questions ? { region: answer } : undefined })
    assert.ok(issue.closed)
    assert.equal(answers.length, 1)
    const text = 'Private deployment detail from the operator'
    final(text)
    await finish()
    assert.ok(b.chat.some((row) => row.text === text))
    checkPrivate()
  })
}

test('an unscoped final cannot answer a dedicated peer question', async (t) => {
  const { final, finish, checkPrivate } = await fixture(t)
  final('Unrelated turn output', { turnId: undefined })
  await finish()
  checkPrivate()
})

for (const source of ['event', 'completed turn']) {
  test('private answer metadata on the ' + source + ' blocks automatic delivery', async (t) => {
    const { final, finish, checkPrivate } = await fixture(t)
    const restricted = { delivery: 'private' }
    const item = final('Private deployment notes', {}, source === 'event' ? restricted : {})
    await finish(source === 'event' ? [] : [{ ...item, ...restricted }])
    checkPrivate()
  })
}

test('an explicit answer after an approval shares only that reply and resumes once', async (t) => {
  const { client, p, ref, act, question, final, finish } = await fixture(t)
  client.emit('request', {
    id: 42,
    method: 'item/commandExecution/requestApproval',
    params: { ...ref, command: 'pwd' },
  })
  const issue = p.issues.find((i) => i.request === 42)
  await act('resolve', { id: issue.id, answer: 'Allow once' })
  client.emit('request', {
    id: 43,
    method: 'item/tool/call',
    params: {
      ...ref,
      callId: 'field',
      tool: 'relay_send',
      arguments: { to: 'A', kind: 'message', replyTo: question.id, text: 'profileId' },
    },
  })
  final('Private deployment notes')
  await finish()
  assert.equal(question.result, 'profileId')
  assert.equal(p.messages.length, 2)
  assert.equal(p.messages[0].text, 'profileId')
  assert.equal(p.workers[0].run.delivery, p.messages[0].id)
  assert.equal(p.tasks[0].attempts.length, 2)
  assert.ok(p.issues.every((i) => i.closed))
})

test('foreign thread and turn events cannot replace the specialist answer', async (t) => {
  const { final, finish, question } = await fixture(t)
  final('profileId')
  final('Foreign turn', { turnId: id() })
  final('Other worker', { threadId: 'A' })
  await finish()
  assert.equal(question.result, 'profileId')
})

test('a second input visible only in the completed turn disqualifies an automatic answer', async (t) => {
  const { final, finish, checkPrivate } = await fixture(t)
  final('Private deployment detail')
  await finish([
    {
      type: 'userMessage',
      id: id(),
      clientId: id(),
      content: [{ type: 'text', text: 'Check the private deployment.' }],
    },
  ])
  checkPrivate()
})

for (const [mode, fields] of [
  ['commentary', { phase: 'commentary' }],
  ['tool output', { delivery: { type: 'tool' } }],
  ['hidden', { isHidden: true }],
  ['wrong inner turn', { turnId: 'other' }],
  ['wrong inner thread', { threadId: 'A' }],
  ['incomplete', { status: 'inProgress' }],
  ['error', { error: 'invalid reply' }],
  ['private snapshot', { delivery: 'private' }],
  ['mismatched snapshot', { text: 'Different final' }],
  ['valid', {}],
]) {
  test('imported peer command requires a visible final on the same turn · ' + mode, async (t) => {
    const { b, final, finish, checkPrivate, question } = await fixture(t)
    b.imported = true
    const command = {
      tool: 'relay_send',
      arguments: { to: 'A', kind: 'message', replyTo: question.id, text: 'profileId' },
    }
    const text = 'RELAY_' + b.run.key + ' ' + JSON.stringify(command)
    const item = final(text, {}, mode.endsWith('snapshot') ? {} : fields)
    await finish([{ ...item, ...fields }])
    if (mode === 'valid') assert.equal(question.result, 'profileId')
    else checkPrivate()
  })
}
