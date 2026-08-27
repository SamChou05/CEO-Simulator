import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const quote = '🌿 use "</tag>"\n and keep spacing '

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  for (const name of ['private-source', 'recipient', 'other']) {
    const p = makeProject(name, '/fixture/' + name, 'main')
    p.workers = ['Sky', 'Sol'].map((name) => ({ name, id: name, chat: [], codex: id() }))
    if (name === 'private-source') {
      p.notes.push({ id: id(), at: 456, text: 'private-left ' + quote + 'private-right', decision: true })
      p.brief.constraints = 'private-rules'
    }
    db.save(p)
  }
  const starts = [],
    steers = []
  function boot() {
    const client = Object.assign(new EventEmitter(), { online: false, signedIn: true })
    client.rpc = async (method, args) => {
      if (method === 'turn/start') {
        starts.push(args)
        return { turn: { id: id() } }
      }
      if (method === 'turn/steer') steers.push(args)
      return {}
    }
    const c = new Coordinator(db, client, undefined, {
      observeCheckout: () => ({ dirty: false, branch: 'main' }),
    })
    c.bind = async () => {}
    return c
  }
  const c = boot()
  const [source, dest, other] = c.projects
  const note = source.notes[0]
  const worker = dest.workers[0]
  const start = note.text.indexOf(quote)
  const action = {
    type: 'shareNote',
    key: id(),
    project: source.id,
    destination: dest.id,
    to: worker.id,
    expectedOwner: c.snapshot().projects[1].workers[0].missionVersion,
    note: note.id,
    at: note.at,
    revision: 1,
    decision: true,
    start,
    end: start + quote.length,
    text: quote,
  }
  const send = (overrides = {}) => c.action({ ...action, ...overrides })
  const online = async () => {
    c.client.online = true
    c.client.emit('ready')
    await flush()
  }
  const assign = async (w) => {
    await c.action({ type: 'task', key: id(), project: dest.id, worker: w, title: 'Build interface' })
    await flush()
  }
  return { db, c, boot, source, dest, other, note, worker, action, send, starts, steers, online, assign }
}

test('a selected brief passage crosses projects only as deferred untrusted context for the chosen agent', async (t) => {
  const { c, source, dest, action, send, starts, online, assign } = fixture(t)
  const before = structuredClone(source)
  const { project, message } = await send()
  assert.equal(project, dest.id)
  assert.deepEqual(source, before)
  const saved = c.snapshot().projects[1].messages[0]
  assert.equal(saved.state, 'sent')
  assert.equal(saved.defer, true)
  assert.equal(saved.id, message)
  assert.deepEqual(saved.noteSource, {
    project: source.id,
    note: action.note,
    at: 456,
    revision: 1,
    decision: true,
    start: action.start,
    end: action.end,
  })
  assert.doesNotMatch(JSON.stringify(dest), /private-/)
  assert.equal(dest.tasks.length, 0)
  await online()
  assert.equal(starts.length, 0)
  await assign('Sol')
  assert.doesNotMatch(JSON.stringify(starts), /🌿/)
  await assign('Sky')
  assert.equal(starts.length, 2)
  assert.equal(dest.messages[0].state, 'received')
  assert.equal(starts[1].input[0].text, 'Build interface')
  assert.doesNotMatch(JSON.stringify(starts[1]), /private-/)
  assert.deepEqual(JSON.parse(groupText(starts[1].additionalContext, 'relayDeferred')), [
    { id: message, kind: 'message', from: 'You', text: quote },
  ])
  await assert.rejects(send({ key: id() }), /already has/)
})

test('a share never steers the running assignment or starts a new turn and can be dismissed', async (t) => {
  const { c, dest, send, starts, steers, online, assign } = fixture(t)
  await online()
  await assign('Sky')
  const result = await send()
  await flush()
  assert.equal(starts.length, 1)
  assert.equal(steers.length, 0)
  assert.equal(dest.messages[0].attempt, undefined)
  await c.action({ type: 'dismissDeferred', id: result.message, key: id(), project: dest.id })
  assert.deepEqual(await send(), result)
  assert.equal(dest.messages[0].dismissed, true)
  const resent = await send({ key: id() })
  assert.notEqual(resent.message, result.message)
})

test('a historical receipt replays across restart and source withdrawal without sending twice', async (t) => {
  const { c, boot, source, dest, other, note, action, send } = fixture(t)
  const [first, second] = await Promise.all([send(), send()])
  assert.deepEqual(first, second)
  await assert.rejects(send({ destination: other.id }), /already shared/)
  await assert.rejects(send({ to: 'Sol' }), /already shared/)
  await c.action({ type: 'deleteNote', id: note.id, key: id(), project: source.id, expectedRevision: 1 })
  const restarted = boot()
  assert.deepEqual(await restarted.action(action), first)
  await assert.rejects(restarted.action({ ...action, key: id() }), /brief entry/)
  const history = restarted.projects.find((p) => p.id === dest.id)
  assert.equal(history.messages.length, 1)
  assert.equal(history.messages[0].text, quote)
  assert.equal(history.events.filter((e) => e.ref === first.message).length, 1)
})

test('sharing rejects stale identities, partial Unicode, invalid ranges and extra instructions', async (t) => {
  const { source, dest, action, send } = fixture(t)
  for (const change of [
    { at: 0 },
    { note: id() },
    { decision: false },
    { revision: 2 },
    { expectedOwner: undefined },
    { to: 'Sol' },
    { text: 'invented' },
    { start: -1 },
    { end: 99999, text: source.notes[0].text.slice(action.start) },
    { end: action.start + 1, text: quote[0] },
    { start: action.end - 1, text: ' ' },
    { from: 'Sol' },
    { defer: false },
    { destination: source.id },
    { project: id() },
    { to: 'missing' },
    { start: '0' },
  ])
    await assert.rejects(send(change))
  assert.equal(dest.messages.length, 0)
  assert.equal(source.messages.length, 0)
})

test('a stale review cannot share an unchanged substring after a finding is edited or removed', async (t) => {
  const { c, note, source, dest, send } = fixture(t)
  delete note.decision
  const edit = {
    id: note.id,
    key: id(),
    type: 'note',
    project: source.id,
    text: note.text + ' updated',
    expectedRevision: 1,
  }
  await c.action(edit)
  await assert.rejects(send({ decision: false }), /brief entry/)
  await send({ decision: false, revision: 2 })
  await c.action({ ...edit, key: id(), type: 'deleteNote', expectedRevision: 2 })
  await assert.rejects(send({ key: id(), decision: false, revision: 2 }), /brief entry/)
  assert.equal(dest.messages[0].text, quote)
})

test('changed recipient settings, ambiguous threads and aliased checkouts fail before publishing', async (t) => {
  for (const mutate of [
    ({ worker }) => (worker.instructions = 'different'),
    ({ worker }) => (worker.archived = true),
    ({ c, worker }) => c.archiving.add(worker),
    ({ worker, dest }) => dest.workers.push({ ...worker }),
    ({ source, worker }) => (source.workers[0].codex = worker.codex),
    ({ source, dest }) => (dest.cwd = source.cwd),
    ({ source }) => (source.demo = true),
    ({ dest }) => (dest.demo = true),
    ({ c, dest }) => c.projects.push({ ...dest }),
  ]) {
    const f = fixture(t)
    mutate(f)
    await assert.rejects(f.send())
    assert.equal(f.dest.messages.length, 0)
  }
})

test('queue bounds and storage failures leave no visible message, event or receipt', async (t) => {
  const { c, db, source, dest, note, action, send, boot } = fixture(t)
  const large = '界'.repeat(5500)
  const old = note.text
  note.text = large
  await assert.rejects(send({ start: 0, end: large.length, text: large }), /16 KiB/)
  note.text = old
  const before = structuredClone(dest)
  const save = db.save.bind(db)
  db.save = () => {
    throw new Error('Disk full')
  }
  await assert.rejects(send(), /Disk full/)
  assert.deepEqual(dest, before)
  for (const p of [source, dest]) {
    c.runtimeWrites.commit(p, [], true)
    await assert.rejects(send(), /pending activity/)
    db.save = save
    assert.equal(c.runtimeWrites.retry(p), true)
    db.save = () => {
      throw new Error('Disk full')
    }
  }
  db.save = save
  assert.deepEqual(dest, before)
  const restarted = boot()
  assert.equal(restarted.projects.find((p) => p.id === dest.id).messages.length, 0)
  await restarted.action(action)
  assert.equal(restarted.projects.find((p) => p.id === dest.id).messages.length, 1)
})
