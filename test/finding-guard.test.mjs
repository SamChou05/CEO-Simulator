import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { reconcileChat } from '../server/conversation.mjs'
import { updateNote } from '../server/project-notes.mjs'
import { makeProject, Store } from '../server/store.mjs'
import { turnContext } from '../server/turn-context.mjs'

const raw = 'Original reply 🧪\r\n  With spacing and a closing </tag>.'
const digest = (text) => createHash('sha256').update(JSON.stringify(text)).digest('hex')
const bookmark = {
  type: 'note',
  key: 'saved',
  worker: 'ari',
  source: 'item',
  sourceRole: 'agent',
  sourceAt: 9,
  sourceDigest: digest(raw),
  text: 'A shorter finding.',
}
function fixture() {
  const p = makeProject('Synthetic', '/fixture', 'main')
  p.workers.push({
    id: 'ari',
    name: 'Ari',
    role: 'Review',
    skin: 1,
    chat: [{ id: 'item', role: 'agent', at: 9, text: raw }],
  })
  return p
}

test('stale saves, removals and retries cannot roll back a finding across restarts', async (t) => {
  const p = fixture()
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(p)
  let c = new Coordinator(db, new EventEmitter())
  const act = (a) => c.action({ project: p.id, ...a })
  const current = () => db.load()[0].notes
  await act(bookmark)
  const original = current()[0]
  assert.equal(original.revision, 1)
  assert.equal(original.sourceDigest, digest(raw))
  assert.ok(!JSON.stringify(original).includes('Original reply'))
  const edit = { type: 'note', key: 'edit', id: original.id, expectedRevision: 1, text: 'Newer text' }
  await act({ ...edit, worker: 'different', source: 'other', sourceDigest: 'forged', decision: true })
  c = new Coordinator(db, new EventEmitter())
  await act(edit)
  const [updated] = current()
  assert.deepEqual(updated, { ...original, text: 'Newer text', updatedAt: updated.updatedAt, revision: 2 })
  assert.ok(updated.updatedAt >= updated.at)
  for (const type of ['note', 'deleteNote']) {
    for (const expectedRevision of [undefined, 1, '2', 3]) {
      await assert.rejects(
        act({ type, id: original.id, key: type + expectedRevision, text: 'Late edit', expectedRevision }),
        /finding changed/,
      )
    }
  }
  assert.deepEqual(current(), [updated])
  await act({ type: 'deleteNote', id: original.id, key: 'remove', expectedRevision: 2 })
  await assert.rejects(act({ ...edit, expectedRevision: 2, key: 'after-removal' }), /not found/)
  assert.deepEqual(current(), [])
})

test('legacy findings start at v1 and no-op saves skip the event and timestamp', () => {
  const p = fixture()
  const legacy = { id: 'legacy', text: 'Before', at: 3, worker: 'ari', source: 'item' }
  p.notes.push(legacy)
  const save = { type: 'note', id: legacy.id, text: '  Before  ', expectedRevision: 1 }
  assert.deepEqual(updateNote(p, save, 8), { note: legacy })
  assert.equal(legacy.revision, undefined)
  assert.equal(legacy.updatedAt, undefined)
  assert.equal(updateNote(p, { ...save, text: 'After' }, 9).event, 'Updated note')
  assert.equal(legacy.revision, 2)
  assert.equal(legacy.updatedAt, 9)
  assert.equal(legacy.sourceDigest, undefined)
  assert.equal(legacy.history, undefined)
  assert.throws(() => updateNote(p, save), /finding changed/)
  p.notes.push({ ...legacy })
  assert.throws(() => updateNote(p, { ...save, type: 'deleteNote', expectedRevision: 2 }), /not found/)
  assert.equal(p.notes.length, 2)
})

test('a refreshed Chat item can retain its ID and time but invalidate the original bookmark', () => {
  const p = fixture(),
    [w] = p.workers
  w.chat = reconcileChat(p, w, [{ id: 'item', role: 'agent', text: raw + '!', at: 333 }])
  assert.equal(w.chat[0].at, 9)
  assert.throws(() => updateNote(p, bookmark), /original chat item/)
  for (const patch of [
    { source: 'missing' },
    { worker: 'other' },
    { worker: undefined },
    { sourceDigest: undefined },
    { sourceRole: 'user' },
    { sourceAt: 3 },
  ]) {
    assert.throws(() => updateNote(p, { ...bookmark, sourceDigest: digest(raw + '!'), ...patch }))
  }
  w.chat.push({ ...w.chat[0] })
  const refreshed = { ...bookmark, sourceDigest: digest(raw + '!') }
  assert.throws(() => updateNote(p, refreshed), /original chat item/)
  w.chat.pop()
  assert.throws(
    () => updateNote(p, { type: 'note', key: 'bare', text: 'No item', worker: 'ari' }),
    /original chat item/,
  )
  p.workers.push({ ...w })
  assert.throws(() => updateNote(p, refreshed), /Thread/)
  assert.equal(p.notes.length, 0)
})

test('reject duplicate bookmarks per thread including grouped sources, preserve user chat and forks', () => {
  const p = fixture()
  p.workers.push({ ...p.workers[0], id: 'fork', chat: [{ ...p.workers[0].chat[0], role: 'user' }] })
  updateNote(p, bookmark)
  assert.throws(() => updateNote(p, { ...bookmark, key: 'later' }), /already saved/)
  const fork = { ...bookmark, worker: 'fork', sourceRole: 'user', key: 'other' }
  const { note } = updateNote(p, fork)
  assert.equal(note.worker, 'fork')
  assert.equal(note.sourceRole, 'user')
  p.notes = [{ id: 'group', sources: [{ worker: 'ari', source: 'item', issue: 'q' }] }]
  assert.throws(() => updateNote(p, bookmark), /already saved/)
})

test('normal context includes active decisions without findings, source bodies or proof metadata', () => {
  const p = fixture()
  const [w] = p.workers
  updateNote(p, bookmark)
  updateNote(p, { type: 'note', key: 'manual', text: 'Private manual finding' })
  updateNote(p, { type: 'note', key: 'decision', decision: true, text: 'Shared choice' })
  const prompt = turnContext(p, w, { id: 'task', worker: w.id, title: 'Inspect' }, [], () => 0)
  assert.match(prompt, /Shared choice/)
  // Even a damaged legacy pin cannot turn a finding into developer context.
  const invalid = { id: 'task', worker: w.id, title: 'Inspect', decisionRefs: [{ id: 'saved', revision: 1 }] }
  assert.doesNotMatch(
    turnContext(p, w, invalid, [], () => 0),
    /shorter finding/,
  )
  assert.doesNotMatch(prompt, /shorter finding|Private manual finding|Original reply|sourceDigest/)
  updateNote(p, { type: 'deleteNote', id: 'decision', expectedRevision: 1 })
  assert.doesNotMatch(
    turnContext(p, w, null, [], () => 0),
    /Shared choice|shorter finding/,
  )
})
