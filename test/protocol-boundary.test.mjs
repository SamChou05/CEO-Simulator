import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const input = 'item/tool/requestUserInput'
const command = 'item/commandExecution/requestApproval'
const file = 'item/fileChange/requestApproval'
const permissions = 'item/permissions/requestApproval'
const updated = 'item/fileChange/patchUpdated'
const resolved = 'serverRequest/resolved'
const prompt = { id: 'field', question: 'Which field?' }
const option = { label: 'Name', description: 'Display name' }

// Exercise both transport listeners with real assignments and a private SQLite store.
async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Approvals', '/fixture', 'main')
  seed.workers = [{ id: 'A', name: 'A', codex: 'thread', chat: [] }]
  db.save(seed)
  const packets = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    answer: (id, result) => packets.push({ id, result }),
    send: (packet) => packets.push(packet),
    rpc: async (method) => (method === 'turn/start' ? { turn: { id: id() } } : {}),
  })
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects
  const [w] = p.workers
  const act = (type, data) => c.action({ project: p.id, type, key: id(), ...data })
  const start = async () => {
    await act('task', { worker: w.id, title: 'Check the API' })
    await flush()
    return w.run.turn
  }
  const turn = await start()
  const request = async (method, fields = {}, key = id()) => {
    client.emit('request', { id: key, method, params: { threadId: w.codex, turnId: w.run.turn, ...fields } })
    await flush()
    return key
  }
  const event = (method, fields = {}) =>
    client.emit('event', { method, params: { threadId: w.codex, turnId: w.run.turn, ...fields } })
  const reply = (issue, answer = 'Allow once', answers) => act('resolve', { id: issue.id, answer, answers })
  const open = () => p.issues.filter((i) => !i.closed)
  const sent = (key) => packets.filter((packet) => packet.id === key)
  const reject = async (method, args) => {
    const key = await request(method, args)
    assert.deepEqual(open(), [])
    assert.equal(p.tasks[0].status, 'working')
    assert.equal(sent(key).length, 1)
    const [packet] = sent(key)
    assert.ok(packet.error || ['decline', 'cancel'].includes(packet.result?.decision))
  }
  const initial = (changes) => event('item/started', { item: { type: 'fileChange', id: 'patch', changes } })
  const update = (changes, turnId = w.run.turn) => event(updated, { itemId: 'patch', turnId, changes })
  return { db, client, p, turn, start, request, event, reply, open, sent, reject, initial, update }
}

for (const [name, questions] of [
  ['missing questions', undefined],
  ['non-array questions', {}],
  ['empty questions', []],
  ['a null question', [null]],
  ['an empty question', [{ ...prompt, question: '  ' }]],
  ['a missing question ID', [{ question: 'Which version?' }]],
  ['duplicate question IDs', [prompt, { ...prompt, question: 'Which version?' }]],
  ['a malformed header', [{ ...prompt, header: {} }]],
  ['a non-array option list', [{ ...prompt, options: 'Name' }]],
  ['a null option', [{ ...prompt, options: [null] }]],
  ['an empty label', [{ ...prompt, options: [{ ...option, label: ' ' }] }]],
  ['a malformed description', [{ ...prompt, options: [{ ...option, description: {} }] }]],
  ['ambiguous labels', [{ ...prompt, options: [option, { ...option, description: 'Legal name' }] }]],
  ['a secret in a later prompt', [prompt, { id: 'secret', question: 'Private marker', isSecret: true }]],
]) {
  test('refuses ' + name + ' without blocking the task or saving a broken form', async (t) => {
    const f = await fixture(t)
    await f.reject(input, { questions })
    assert.deepEqual(f.db.load()[0].issues, [])
    assert.doesNotMatch(JSON.stringify(f.db.history(f.p)), /Private marker/)
  })
}

test('a correct multi-question form keeps answer IDs and rejects partial submission', async (t) => {
  const f = await fixture(t)
  const key = await f.request(input, {
    questions: [prompt, { id: 'format', question: 'Which format?', options: [option] }],
  })
  const [issue] = f.open()
  await assert.rejects(f.reply(issue, 'Title', { field: 'Title' }))
  assert.deepEqual(f.sent(key), [])
  await f.reply(issue, 'Title · Name', { field: 'Title', format: 'Name' })
  assert.deepEqual(f.sent(key), [
    { id: key, result: { answers: { field: { answers: ['Title'] }, format: { answers: ['Name'] } } } },
  ])
})

test('unknown requests are refused and MCP elicitation is declined', async (t) => {
  const f = await fixture(t)
  await f.reject('item/newAction/requestApproval', { command: 'Example' })
  const key = await f.request('mcpServer/elicitation/request')
  assert.equal(f.sent(key)[0].result.action, 'decline')
  assert.deepEqual(f.open(), [])
})

test('an unknown command kind cannot use the generic approval prompt', async (t) => {
  const f = await fixture(t)
  await f.reject(command, { kind: 'unrecognized', command: 'Example' })
})

test('Relay cannot grant permissions with no usable request profile', async (t) => {
  const f = await fixture(t)
  await f.reject(permissions, { permissions: null })
  await f.reject(permissions, { permissions: 'invalid' })
})

test('a command without an available one-time decision cannot receive accept', async (t) => {
  const f = await fixture(t)
  const key = await f.request(command, {
    command: 'Preview',
    availableDecisions: ['acceptForSession', 'decline'],
  })
  const [issue] = f.open()
  if (issue) {
    await assert.rejects(f.reply(issue))
    await f.reply(issue, 'Decline')
  }
  assert.equal(f.sent(key).length, 1)
  const [packet] = f.sent(key)
  assert.ok(packet.error || packet.result?.decision === 'decline')
})

test('a managed network command discloses the destination alongside additional file access', async (t) => {
  const f = await fixture(t)
  const key = await f.request(command, {
    kind: 'command',
    itemId: 'cmd',
    command: 'Preview',
    cwd: '/fixture',
    networkApprovalContext: { host: 'preview.invalid', protocol: 'https' },
    additionalPermissions: { network: null, fileSystem: { read: ['/shared/cache'], write: null } },
    availableDecisions: ['accept', 'decline'],
  })
  const [issue] = f.open()
  for (const text of ['preview.invalid', 'https', '/shared/cache', 'Preview', '/fixture'])
    assert.ok(issue.reason.includes(text), text)
  await f.reply(issue)
  assert.deepEqual(f.sent(key), [{ id: key, result: { decision: 'accept' } }])
})

test('a terminal input approval identifies stdin even if a shell command is supplied', async (t) => {
  const f = await fixture(t)
  const key = await f.request(command, {
    kind: 'writeStdin',
    itemId: 'cmd',
    approvalId: 'prompt',
    command: 'Example',
  })
  const [issue] = f.open()
  assert.match(issue.title, /stdin|input|terminal/i)
  await f.reply(issue, 'Decline')
  assert.deepEqual(f.sent(key), [{ id: key, result: { decision: 'decline' } }])
})

test('permission grants use the reviewed profile for this turn only', async (t) => {
  const f = await fixture(t)
  const profile = { network: { enabled: true }, fileSystem: null }
  const key = await f.request(permissions, { itemId: 'auth', cwd: '/fixture', permissions: profile })
  const [issue] = f.open()
  assert.match(issue.reason, /network/)
  await f.reply(issue)
  assert.deepEqual(f.sent(key), [{ id: key, result: { permissions: profile, scope: 'turn' } }])
  f.event(resolved, { requestId: key })
  assert.equal(issue.closed, 'Allow once')
  assert.equal(f.sent(key).length, 1)
})

const change = (diff, path = 'src/index.js') => ({ path, diff, kind: { type: 'update', move_path: null } })
const approval = { itemId: 'patch' }

test('a command sharing a file item ID never borrows patch evidence', async (t) => {
  const f = await fixture(t)
  f.initial([change('FILE_ONLY')])
  await f.request(command, { ...approval, command: 'Preview' })
  const [issue] = f.open()
  assert.doesNotMatch(issue.reason, /FILE_ONLY/)
  assert.match(issue.reason, /Preview/)
})

test('an approval uses the latest proposed patch, including its destination', async (t) => {
  const f = await fixture(t)
  f.initial([change('OUTDATED')])
  f.update([{ ...change('REVISED'), kind: { type: 'update', move_path: 'src/moved.js' } }])
  await f.request(file, approval)
  const [issue] = f.open()
  assert.match(issue.reason, /REVISED/)
  assert.match(issue.reason, /src\/moved\.js/)
  assert.doesNotMatch(issue.reason, /OUTDATED/)
})

for (const [name, edits] of [
  ['bytes', [change('EDITED')]],
  ['path', [change('BEFORE', 'src/other.js')]],
]) {
  test('changed ' + name + ' decline the original file callback once and require fresh review', async (t) => {
    const f = await fixture(t)
    f.initial([change('BEFORE')])
    const key = await f.request(file, approval)
    const [original] = f.open()
    f.update([change('BEFORE')])
    assert.deepEqual(f.sent(key), [])
    assert.ok(!original.closed)
    f.update(edits)
    f.update(edits)
    await flush()
    assert.deepEqual(f.sent(key), [{ id: key, result: { decision: 'decline' } }])
    assert.ok(original.closed)
    assert.match(original.reason, /BEFORE/)
    await assert.rejects(f.reply(original))
    const another = await f.request(file, approval)
    const [current] = f.open()
    assert.notEqual(current.id, original.id)
    for (const text of [edits[0].path, edits[0].diff]) assert.ok(current.reason.includes(text))
    f.event(resolved, { requestId: key, turnId: undefined })
    assert.ok(!current.closed)
    await f.reply(current)
    assert.deepEqual(f.sent(another), [{ id: another, result: { decision: 'accept' } }])
  })
}

test('a reused file ID cannot bind old evidence or retire a newer same-ID approval across turns', async (t) => {
  const f = await fixture(t)
  f.initial([change('OLD')])
  const key = await f.request(file, approval, 0)
  const [old] = f.open()
  f.event('turn/completed', { turn: { id: f.turn, status: 'completed' } })
  await flush()
  await f.start()
  // Reusing the ID before this turn supplies its own evidence cannot
  // attach a previous diff. A root-only prompt can be declined normally.
  await f.request(file, { ...approval, grantRoot: '/fixture/src' })
  const [withoutPatch] = f.open()
  if (withoutPatch) {
    assert.doesNotMatch(withoutPatch.reason, /OLD/)
    await f.reply(withoutPatch, 'Decline')
  }
  f.initial([change('CURRENT')])
  await f.request(file, approval, key)
  const [current] = f.open()
  f.update([change('STALE')], f.turn)
  f.event(resolved, { requestId: key, turnId: f.turn })
  f.event(resolved, { requestId: String(key), turnId: undefined })
  assert.ok(old.closed && !current.closed)
  assert.match(current.reason, /CURRENT/)
  assert.doesNotMatch(current.reason, /OLD|STALE/)
  await assert.rejects(f.reply(old))
  assert.deepEqual(f.sent(key), [])
  await f.reply(current)
  assert.deepEqual(f.sent(key), [{ id: key, result: { decision: 'accept' } }])
})

test('only a complete answer map may answer a numeric question ID', async (t) => {
  const f = await fixture(t)
  const key = await f.request(input, { questions: [{ id: '0', question: 'Which version?' }] })
  const [issue] = f.open()
  for (const answers of [undefined, null, 'v2', ['v2'], {}, { other: 'v2' }, { 0: ' ' }]) {
    await assert.rejects(f.reply(issue, 'v2', answers))
    assert.deepEqual(f.sent(key), [])
    assert.ok(!issue.closed)
  }
  await f.reply(issue, 'v2', { 0: 'v2' })
  assert.deepEqual(f.sent(key), [{ id: key, result: { answers: { 0: { answers: ['v2'] } } } }])
})

// JavaScript enumerates integer keys before ordinary string keys. Neither
// enumeration order nor the order of typing should rewrite the receipt.
for (const [first, second] of [
  ['version', 'style'],
  ['2', '1'],
]) {
  test('input receipt and history follow question order for IDs ' + first + ' and ' + second, async (t) => {
    const f = await fixture(t)
    const key = await f.request(input, {
      questions: [
        { id: first, question: 'Which version?' },
        { id: second, question: 'Which style?' },
      ],
    })
    const [issue] = f.open()
    const answers = { [second]: 'API', [first]: 'v2' }
    await f.reply(issue, Object.values(answers).join(' · '), answers)
    assert.deepEqual(f.sent(key), [
      { id: key, result: { answers: { [first]: { answers: ['v2'] }, [second]: { answers: ['API'] } } } },
    ])
    assert.match(issue.closed, /v2[\s\S]*API/)
    const receipt = f.db.history(f.p).find((e) => e.ref === issue.id && e.kind === 'decision')
    assert.equal(receipt.detail, issue.closed)
  })
}

const profile = { network: { enabled: true }, fileSystem: null }
for (const [method, fields] of [
  [command, { kind: 'command', command: 'Preview', permissions: profile }],
  [file, { itemId: 'patch', grantRoot: '/fixture/src', permissions: profile }],
  [permissions, { cwd: '/fixture', permissions: profile, command: 'Preview' }],
]) {
  test('rejects conflicting permission and action fields on ' + method, async (t) => {
    const f = await fixture(t)
    await f.reject(method, fields)
  })
}

test('permission history retains the requesting agent and checkout after a rename', async (t) => {
  const f = await fixture(t)
  const w = f.p.workers[0]
  w.role = 'Reviewer'
  w.cwd = '/fixture/isolated'
  await f.request(command, { command: 'Preview' })
  const [issue] = f.open()
  w.name = 'Renamed'
  w.role = 'Writer'
  f.p.name = 'Another name'
  await f.reply(issue, 'Decline')
  assert.deepEqual(f.db.load()[0].issues[0].requestActor, {
    name: 'A',
    role: 'Reviewer',
    project: 'Approvals',
    checkout: '/fixture/isolated',
  })
})

test('a changed patch retires local consent if the transport closes before the decline', async (t) => {
  const f = await fixture(t)
  f.initial([change('BEFORE')])
  const key = await f.request(file, approval)
  const [original] = f.open()
  // The last stdout notification can arrive after stdin stops accepting writes.
  const attempted = []
  f.client.answer = (id, result) => {
    attempted.push({ id, result })
    throw new Error('Codex is offline')
  }
  assert.doesNotThrow(() => f.update([change('EDITED')]))
  f.update([change('EDITED')])
  f.event(resolved, { requestId: key, turnId: undefined })
  await assert.rejects(f.reply(original))
  assert.deepEqual(attempted, [{ id: key, result: { decision: 'decline' } }])
  assert.deepEqual(f.open(), [])
  const [saved] = f.db.load()
  assert.equal(saved.tasks[0].status, 'working')
  assert.match(saved.issues[0].closed, /patch changed.*could not confirm decline/i)
  assert.equal(f.db.history(f.p).filter((e) => e.kind === 'warning').length, 1)
})
