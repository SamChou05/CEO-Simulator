import assert from 'node:assert/strict'
import test from 'node:test'
import { commitLibrary } from '../src/teams/library.mjs'
import { readPresets, starters } from '../src/teams/presets.mjs'

const preset = (id) => ({ ...starters[0], id, name: 'Role ' + id })
const a = preset('A')
const b = preset('B')

function fixture(t, locks) {
  const key = t.name
  const db = new Map()
  const globals = { localStorage: { getItem: (k) => db.get(k) }, navigator: { locks } }
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() =>
      old ? Object.defineProperty(globalThis, name, old) : Reflect.deleteProperty(globalThis, name),
    )
  }
  const store = { text: '', temporary: false, setText: (text) => db.set(key, text) }
  return {
    store,
    read: () => readPresets(db.get(key)),
    save: (before, after) => commitLibrary(key, store, before, after),
  }
}

test('simultaneous saves from two stale snapshots use the lock and retain both new presets', async (t) => {
  let tail = Promise.resolve()
  const calls = []
  const { save, read } = fixture(t, {
    request(key, commit) {
      calls.push(key)
      tail = tail.then(commit)
      return tail
    },
  })
  await Promise.all([save(undefined, a), save(undefined, b)])
  assert.deepEqual(calls, [t.name, t.name])
  assert.deepEqual(
    read().map((p) => p.id),
    ['B', 'A'],
  )
  await save(a, { ...a, name: 'Updated' })
  await save(b, undefined)
  assert.deepEqual(
    read().map((p) => p.name),
    ['Updated'],
  )
})

test('a temporary library returns to durable storage when the baseline is unchanged', async (t) => {
  const { save, read, store } = fixture(t)
  const persist = store.setText
  store.setText = (text) => {
    store.text = text
    store.temporary = true
  }
  await save(undefined, a)
  assert.deepEqual(read(), [])
  store.setText = persist
  await save(undefined, b)
  assert.deepEqual(
    read().map((p) => p.id),
    ['B', 'A'],
  )
})

test('stale edits, deletions and name conflicts cannot overwrite another tab without Web Locks', async (t) => {
  const { save, read } = fixture(t)
  await save(undefined, a)
  const latest = { ...a, name: 'New' }
  await save(a, latest)
  await assert.rejects(save(a, { ...a, name: 'Old' }), /changed/)
  await assert.rejects(save(a, undefined), /changed/)
  await assert.rejects(save(undefined, a), /already exists/)
  await assert.rejects(save(undefined, { ...b, name: ' NEW ' }), /in use/)
  await assert.rejects(save(undefined, { ...b, name: starters[0].name }), /in use/)
  assert.equal(read()[0].name, 'New')
  await save(latest, undefined)
  await assert.rejects(save(latest, a), /changed/)
  assert.equal(read().length, 0)
})

test('temporary edits cannot replace another tab’s durable changes after quota recovery', async (t) => {
  const { save, read, store } = fixture(t)
  await save(undefined, a)
  const persist = store.setText
  store.setText = (text) => {
    store.text = text
    store.temporary = true
  }
  const local = { ...a, name: 'Temporary' }
  await save(a, local)
  await save(local, { ...a, name: 'Still temporary' })
  const copy = readPresets(store.text)[0]
  assert.equal(copy.name, 'Still temporary')
  persist(JSON.stringify([b, a]))
  store.setText = persist
  await assert.rejects(save(copy, a), /temporary presets/)
  assert.deepEqual(
    read().map((p) => p.id),
    ['B', 'A'],
  )
  assert.equal(readPresets(store.text)[0].name, copy.name)
})
