import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createSpace } from '../server/desk-spaces.mjs'
import { memoryService } from '../server/memory.mjs'
import { Store } from '../server/store.mjs'

const draft = ['collect', 'draft', 'review']
const corrections = ['blockers-first', 'owners']
const space = 'today'
const source = (id, workspace = space, revision = 1) => ({ space: workspace, kind: 'report', id, revision })
const inspect = (service, space = 'today') => service.request({ space, action: 'inspect' })
const recall = (service, space, query) => service.request({ space, action: 'recall', query }).items
const procedures = (service, space = 'today') =>
  inspect(service, space).items.filter((item) => item.kind === 'procedure')
function settings(service, space = 'today', contribute = true, read = true) {
  return service.request({
    space,
    action: 'settings',
    read,
    contribute,
    expected: inspect(service, space).revision,
  })
}
function change(service, item, action, text) {
  return service.request({
    space: item.space,
    action,
    id: item.id,
    expected: item.revision,
    ...(text === undefined ? {} : { text }),
  })
}

function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  return { db: store.db, service: memoryService(store.db) }
}

test('request exposes only exact UI actions and authorized recall, never observation hooks', (t) => {
  const { service } = fixture(t)
  const initial = { read: false, contribute: false, revision: 0, items: [] }
  assert.deepEqual(inspect(service), initial)
  const action = { space, action: 'inspect' }
  let invoked = false
  const getter = Object.defineProperty({ ...action }, 'space', {
    enumerable: true,
    get() {
      invoked = true
      return space
    },
  })
  for (const body of [
    null,
    1,
    [],
    {},
    action.action,
    { action: 'inspect' },
    { space: 'not-a-space', action: 'inspect' },
    { ...action, query: '' },
    { ...action, [Symbol('extra')]: true },
    getter,
    Object.create(action),
    Object.defineProperty({ ...action }, 'extra', { value: true }),
    new Proxy(action, {}),
    { space, action: 'record' },
    { space, action: 'completed' },
    { space, action: 'remember' },
    { space, action: 'recall' },
    { space, action: 'recall', query: 'private', limit: 2 },
    { space, action: 'recall', query: 'a'.repeat(4001) },
    { space, action: 'recall', query: null },
    { space, action: 'clear' },
    { space, action: 'clear', expected: 0, all: true },
    { space, action: 'settings', expected: 0, contribute: true, read: false, extra: false },
  ])
    assert.throws(() => service.request(body), { status: 400 })
  assert.equal(invoked, false)
  assert.deepEqual(inspect(service), initial)
  assert.deepEqual(service.request({ space, action: 'recall', query: 'release' }), { items: [] })
})

test('completed saves only opted-in observations, consolidates in the background and never queues itself', async (t) => {
  const { service } = fixture(t)
  const one = source('private-client-1')
  const two = source('private-client-2')
  service.completed(space, one, draft, corrections)
  assert.equal(inspect(service).revision, 0)
  settings(service, space, true, false)
  service.completed(space, two, draft, corrections)
  service.completed(space, two, draft, corrections)
  await tick()
  assert.equal(inspect(service).items.length, 1)
  service.completed(space, one, draft, [...corrections, 'deadlines'])
  const before = inspect(service)
  assert.equal(before.items.length, 2)
  assert.deepEqual(procedures(service), [])
  await tick()
  const [procedure] = procedures(service)
  assert.equal(procedure.scope, 'workspace')
  assert.deepEqual(new Set(procedure.sources.map((s) => s.id)), new Set([one.id, two.id]))
  assert.match(procedure.text, /blockers before progress/)
  assert.match(procedure.text, /ask about missing owners/)
  assert.doesNotMatch(procedure.text, /private-client|due date|Completed workflow/)
  assert.deepEqual(recall(service, space, 'blockers'), [])
  const after = inspect(service)
  assert.equal(after.revision, before.revision + 1)
  assert.throws(() => service.request({ space, action: 'clear', expected: before.revision }), { status: 409 })
  service.completed(space, one, draft, corrections)
  await tick()
  assert.deepEqual(inspect(service), after)
  settings(service)
  assert.ok(recall(service, space, 'blockers').some((item) => item.id === procedure.id))
})

test('queue rechecks active consent, corrections, supersession, rollback and deletion across windows', async (t) => {
  for (const kind of ['forget', 'clear', 'edit', 'disable', 'replace', 'rollback']) {
    const { db, service } = fixture(t)
    const other = memoryService(db)
    settings(service)
    const first = service.completed(space, source('a'), draft)
    if (kind === 'rollback') db.exec('BEGIN')
    service.completed(space, source('b'), draft)
    if (kind === 'rollback') db.exec('ROLLBACK')
    if (kind === 'forget') change(other, first, 'forget')
    if (kind === 'edit') change(other, first, 'edit', first.text)
    if (kind === 'disable') settings(other, space, false, true)
    if (kind === 'replace') other.completed(space, source('a', space, 2), ['compare', 'verify'])
    if (kind === 'clear') other.request({ space, action: 'clear', expected: inspect(other).revision })
    const current = inspect(other)
    await tick()
    assert.deepEqual(inspect(service), current, kind)
    assert.deepEqual(procedures(service), [], kind)
  }
})

test('only approved wording reaches another workspace, with revocation and source removal enforced', async (t) => {
  const { service, db } = fixture(t)
  const owner = 'custom-' + randomUUID()
  createSpace(db, { id: owner, name: 'Private client' })
  settings(service, owner)
  settings(service, 'coding', false, true)
  for (const id of ['private-first', 'private-second'])
    service.completed(owner, source(id, owner), ['import', 'group', 'link', 'assign'], 'owners')
  await tick()
  const [procedure] = procedures(service, owner)
  assert.match(procedure.text, /Group related records/)
  const query = () => recall(service, 'coding', 'owners')
  assert.deepEqual(query(), [])
  const wording = 'Ask about missing owners.'
  const shared = change(service, procedure, 'share', wording)
  const copy = shared.items.find((row) => row.scope === 'personal')
  assert.deepEqual(query(), [{ ...copy, text: wording, space: 'coding', sources: [] }])
  const revoked = change(service, copy, 'revoke')
  assert.deepEqual(query(), [])
  change(
    service,
    revoked.items.find((row) => row.id === procedure.id),
    'share',
    wording,
  )
  assert.equal(query().length, 1)
  const original = shared.items.find((row) => row.kind === 'event')
  change(service, original, 'forget')
  assert.deepEqual(query(), [])
  assert.deepEqual(procedures(service, owner), [])
  service.completed(owner, original.sources[0], ['import', 'group', 'link', 'assign'], 'owners')
  await tick()
  assert.equal(inspect(service, owner).items.length, 1)
})

test('remember forwards safe local observations and explicit actions still reject stale revisions', async (t) => {
  const { service } = fixture(t)
  const event = { kind: 'fact', sources: [source('one')], text: 'Review before release.' }
  service.remember(space, event)
  settings(service)
  for (const input of [
    { ...event, text: 'token: do-not-save' },
    { ...event, sources: [source('one', 'coding')] },
    { ...event, extra: 'secret' },
  ])
    assert.equal(service.remember(space, input), undefined)
  service.completed(space, source('b'), ['collect', 'private-client'])
  service.completed(space, source('b'), draft, ['private notes'])
  service.completed(space, { ...source('b'), title: 'private' }, draft)
  service.completed(space, source('b', 'coding'), draft)
  assert.deepEqual(inspect(service).items, [])
  const saved = service.remember(space, event)
  assert.deepEqual(recall(service, space, 'release'), [saved])
  const edited = change(service, saved, 'edit', 'Review before launch.')
  assert.deepEqual(recall(service, space, 'release'), [])
  assert.deepEqual(recall(service, space, 'launch'), edited.items)
  assert.throws(() => change(service, saved, 'forget'), { status: 409 })
  await tick()
  assert.deepEqual(inspect(service), edited)
})

test('failed observation and consolidation cannot roll back the original work or abort the next batch', async (t) => {
  const { service, db } = fixture(t)
  settings(service)
  db.exec(`CREATE TEMP TRIGGER reject_memory BEFORE INSERT ON memory_items
    BEGIN SELECT RAISE(ABORT,'failed observer'); END;
    BEGIN;
    INSERT INTO projects VALUES ('demo','{}')`)
  service.completed(space, source('first'), draft)
  service.remember(space, { kind: 'fact', text: 'Keep private.', sources: [source('fact')] })
  db.exec('COMMIT; DROP TRIGGER reject_memory')
  assert.equal(db.prepare("SELECT data FROM projects WHERE id='demo'").get().data, '{}')
  assert.deepEqual(inspect(service).items, [])
  db.exec(`CREATE TEMP TRIGGER reject_procedure BEFORE INSERT ON memory_items WHEN NEW.kind='procedure'
    BEGIN SELECT RAISE(ABORT,'failed procedure'); END`)
  service.completed(space, source('first'), draft)
  service.completed(space, source('second'), draft)
  await tick()
  assert.equal(inspect(service).items.length, 2)
  db.exec('DROP TRIGGER reject_procedure')
  service.completed(space, source('third'), draft)
  await tick()
  assert.equal(procedures(service).length, 1)
})

test('restart retains completed evidence and never relearns a forgotten procedure from replay', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-memory-service-'))
  const path = join(dir, 'relay.sqlite')
  let store = new Store(path)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true })
  })
  let service = memoryService(store.db)
  settings(service)
  service.completed(space, source('first'), draft)
  store.close()
  await tick()
  store = new Store(path)
  service = memoryService(store.db)
  service.completed(space, source('second'), draft)
  await tick()
  const [procedure] = procedures(service)
  change(service, procedure, 'forget')
  store.close()
  store = new Store(path)
  service = memoryService(store.db)
  for (const id of ['first', 'second', 'third']) service.completed(space, source(id), draft)
  await tick()
  assert.deepEqual(procedures(service), [])
  assert.equal(inspect(service).items.length, 3)
})
