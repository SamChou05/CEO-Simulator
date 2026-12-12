import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Profiles', '/fixture', 'main')
  p.workers = ['A', 'B', 'C'].map((key, skin) => ({
    id: key,
    name: 'Agent ' + key,
    role: 'Engineer',
    lead: key === 'A',
    skin,
    codex: 'thread-' + key,
    chat: [],
  }))
  db.save(p)
  const calls = []
  const client = new EventEmitter()
  client.rpc = async (method, params) => {
    calls.push([method, params])
    assert.ok(['thread/name/set', 'thread/archive'].includes(method))
    return client.pending?.promise
  }
  let c = new Coordinator(db, client)
  const act = (type, fields) => c.action({ type, key: id(), project: p.id, ...fields })
  const edit = (fields) =>
    act('editWorker', { id: 'B', name: 'Agent B', role: 'Engineer', skin: 1, ...fields })
  const saved = () => db.load()[0]
  const view = () => c.snapshot().projects[0].workers
  const restart = () => {
    c = new Coordinator(db, new EventEmitter())
  }
  return { db, client, act, edit, calls, saved, view, restart }
}

test('an older editor cannot revert a profile, including after a restart or an unversioned save', async (t) => {
  const { edit, client, calls, saved, view, restart } = fixture(t)
  client.models = [{ id: 'Fast', efforts: ['low'] }]
  const latest = {
    key: id(),
    expectedProfileRevision: 0,
    role: 'Review',
    name: 'Ada',
    skin: 3,
    model: 'Fast',
    effort: 'low',
    instructions: 'Internal rules',
  }
  assert.equal(await edit(latest), 'B')
  assert.equal(view()[1].profileRevision, 1)
  assert.equal(calls.length, 1)
  const prior = saved()
  for (const expectedProfileRevision of [0, 2, -1, 1.1, '1', null, true, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(edit({ expectedProfileRevision, name: 'Older', role: 'Owner' }), /profile changed/)
  }
  assert.equal(calls.length, 1)
  assert.deepEqual(saved(), prior)
  assert.ok(!JSON.stringify(prior.calls).includes(latest.instructions))
  await edit({ name: 'Ada', role: 'QA' })
  assert.equal(view()[1].profileRevision, 2)
  restart()
  assert.equal(await edit(latest), 'B')
  await assert.rejects(edit({ ...latest, expectedProfileRevision: 2 }), /different action/)
  await assert.rejects(edit({ expectedProfileRevision: 1, name: 'Ada' }), /profile changed/)
  assert.equal(saved().workers[1].role, 'QA')
  assert.equal(view()[1].profileRevision, 2)
  assert.equal(saved().events.length, 2)
})

test('a competing rename is blocked and an intervening edit invalidates a pending rename', async (t) => {
  const { edit, client, calls, saved } = fixture(t)
  const rename = Promise.withResolvers()
  client.pending = rename
  const pending = edit({ name: 'Renamed', expectedProfileRevision: 0 })
  client.pending = undefined
  assert.equal(calls.length, 1)
  await assert.rejects(edit({ name: 'Another', expectedProfileRevision: 0 }), /rename/)
  assert.equal(calls.length, 1)
  await edit({ role: 'Review', instructions: 'New', expectedProfileRevision: 0 })
  const before = saved()
  rename.resolve({})
  await assert.rejects(pending, /profile changed.*Codex already accepted/)
  assert.deepEqual(saved(), before)
  await edit({ name: 'Latest', role: 'Review', expectedProfileRevision: 1 })
  assert.equal(saved().workers[1].profileRevision, 2)
})

test('a failed remote rename releases the reservation without advancing the profile', async (t) => {
  const { edit, client, saved } = fixture(t)
  client.pending = Promise.withResolvers()
  const change = { key: id(), name: 'Renamed', expectedProfileRevision: 0 }
  const pending = edit(change)
  client.pending.reject(new Error('Disconnected'))
  await assert.rejects(pending, /Disconnected/)
  assert.deepEqual(saved().calls, {})
  client.pending = undefined
  assert.equal(await edit(change), 'B')
  assert.equal(saved().workers[1].profileRevision, 1)
})

test('lead transfers version only affected profiles and roll back together on write failure', async (t) => {
  const { db, view, edit, act, saved } = fixture(t)
  const versions = () => view().map((w) => w.profileRevision ?? 0)
  const promote = { key: id(), lead: true, expectedLeadId: 'A', expectedProfileRevision: 0 }
  const before = saved()
  db.db.exec(
    "CREATE TEMP TRIGGER fault BEFORE INSERT ON history BEGIN SELECT RAISE(ABORT,'failed event'); END",
  )
  await assert.rejects(edit(promote), /failed event/)
  assert.deepEqual(saved(), before)
  assert.deepEqual(versions(), [0, 0, 0])
  db.db.exec('DROP TRIGGER fault')
  await edit(promote)
  assert.deepEqual(versions(), [1, 1, 0])
  await assert.rejects(edit({ id: 'A', name: 'Agent A', expectedProfileRevision: 0 }), /profile changed/)
  await act('worker', { name: 'New lead', role: 'Lead', lead: true, expectedLeadId: 'B' })
  assert.deepEqual(versions(), [1, 2, 0, 0])
  assert.equal(saved().workers[1].profileRevision, 2)
})

test('unrelated goals, queue and movement preserve a profile draft, but no other receipt confirms it', async (t) => {
  const { act, edit, view } = fixture(t)
  const key = id()
  await act('move', { key, id: 'B', x: 10, y: 20 })
  await act('workerGoal', { worker: 'B', expectedRevision: 0, text: 'Finish QA' })
  await act('pauseWorker', { worker: 'B', paused: true, expectedRevision: 0 })
  await assert.rejects(edit({ key, expectedProfileRevision: 0 }), /different action/)
  await edit({ role: 'QA', expectedProfileRevision: 0 })
  const w = view()[1]
  assert.equal(w.profileRevision, 1)
  assert.equal(w.goal.text, 'Finish QA')
  assert.equal(w.queuePaused, true)
  assert.deepEqual(w.pos, { x: 10, y: 20 })
})

test('a guarded edit requires an active exact ID before and after the remote rename', async (t) => {
  const { client, act, edit, calls, saved } = fixture(t)
  const change = { expectedProfileRevision: 0, name: 'Rename' }
  await assert.rejects(edit({ ...change, id: 'Agent B' }), /found|ID/)
  const rename = Promise.withResolvers()
  client.pending = rename
  const pending = edit(change)
  const archive = Promise.withResolvers()
  client.pending = archive
  const archiving = act('archive', { id: 'B' })
  await assert.rejects(edit(change), /Restore|archiv/)
  rename.resolve({})
  await assert.rejects(pending, /Restore|archiv/)
  archive.resolve({})
  await archiving
  await assert.rejects(edit(change), /Restore|archiv/)
  assert.deepEqual(
    calls.map(([method]) => method),
    ['thread/name/set', 'thread/archive'],
  )
  assert.equal(saved().workers[1].profileRevision, undefined)
})
