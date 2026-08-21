import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

// Exercise the real validator and local draft adapter against isolated storage.
// Each call to read() takes a fresh snapshot, simulating the next render.
const { outputFiles } = await build({
  absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
  entryPoints: ['src/preview/repro.ts'],
  external: ['react'],
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'model',
})
const key = 'relay:preview:checks:Garden'
function fixture() {
  const storage = new Map()
  const localStorage = {
    getItem: (k) => storage.get(k),
    setItem: (k, value) => storage.set(k, value),
    removeItem: (k) => storage.delete(k),
  }
  const model = runInNewContext(outputFiles[0].text + '\nmodel', {
    URL,
    window: { location: { href: 'http://127.0.0.1:4321/' } },
    localStorage,
    require(name) {
      assert.equal(name, 'react')
      return { useMemo: (compute) => compute(), useSyncExternalStore: (_, snapshot) => snapshot() }
    },
  })
  return { ...model, storage, localStorage, read: (project = 'Garden') => model.useReproChecks(project) }
}

const annotation = {
  id: 1,
  url: 'http://localhost:5173/form?lang=en#settings',
  viewport: { name: 'Mobile', width: 390, height: 844 },
  rect: { x: 300, y: 800, width: 90, height: 44 },
  label: 'Save button',
  note: '1. Scroll down.\n2. Tap Save.',
}
const check = { id: 'one', annotation, worker: '', expected: 'Dialog closes', actual: 'Dialog remains' }
const result = { status: 'fail', at: Date.UTC(2026, 5, 2), actual: 'Still visible after refresh' }

test('preview checklist persists by project, accepts unassigned owners and upserts at capacity', () => {
  const { read, storage, checkLimit, viewports } = fixture()
  assert.equal(checkLimit, 40)
  read().save({ ...check, annotation: { ...annotation, selected: true } })
  assert.deepEqual(JSON.parse(storage.get(key)), [check])
  assert.equal(read('Other').checks.length, 0)
  assert.equal(read().checks[0].annotation.viewport, viewports[2])
  for (let n = 1; n < checkLimit; n++) read().save({ ...check, id: String(n) })
  read().save({ ...check, id: 'overflow' })
  assert.equal(read().checks.length, checkLimit)
  assert.ok(!read().checks.some((c) => c.id === 'overflow'))
  const updated = { ...check, worker: 'ari', result: { ...result, status: 'pass', actual: '' } }
  read().save(updated)
  assert.deepEqual(structuredClone(read().checks.filter((c) => c.id === 'one')), [
    { ...updated, editVersion: 1 },
  ])
  read().remove('one')
  assert.equal(read().checks.length, checkLimit - 1)
  read().save({ ...check, id: 'replacement' })
  assert.equal(read().checks.length, checkLimit)
})

test('preview checklist isolates malformed records, unsafe URLs and out-of-bounds rectangles', () => {
  const { read, storage } = fixture()
  for (const text of ['[{', '{}', 'null', 'false']) {
    storage.set(key, text)
    assert.equal(read().checks.length, 0)
  }
  const invalid = [
    null,
    {},
    { ...check, id: '  ' },
    { ...check, worker: 2 },
    { ...check, steps: [] },
    { ...check, steps: 'x'.repeat(4001) },
    { ...check, expected: '' },
    { ...check, actual: 'a'.repeat(2001) },
    { ...check, annotation: null },
    ...[
      { id: 0 },
      { label: 'x'.repeat(81) },
      { note: 'x'.repeat(4001) },
      { url: 'https://example.invalid/' },
      { url: 'http://localhost:4321' },
      { url: 'http://[::1]:5173' },
      { viewport: { ...annotation.viewport, name: 'Desktop' } },
      { viewport: { ...annotation.viewport, width: 391 } },
      { rect: null },
      ...[{ x: -1 }, { y: 0.5 }, { height: 0 }, { width: 91 }, { y: 801 }].map((patch) => ({
        rect: { ...annotation.rect, ...patch },
      })),
    ].map((patch) => ({ ...check, annotation: { ...annotation, ...patch } })),
    ...[
      null,
      { ...result, status: 'pending' },
      { ...result, at: 0 },
      { ...result, at: Number.MAX_SAFE_INTEGER },
      { ...result, actual: 45 },
      { ...result, actual: 'a'.repeat(2001) },
    ].map((result) => ({ ...check, result })),
  ]
  const good = { ...check, id: 'two', result }
  storage.set(key, JSON.stringify([...invalid, good, good]))
  assert.deepEqual(structuredClone(read().checks), [good])
  for (const entry of invalid) read().save(entry)
  assert.deepEqual(structuredClone(read().checks), [good])
})

test('preview keeps four distinct earlier tasks locally without exporting their IDs', () => {
  const { read, taskLinks, checkContext, storage } = fixture()
  let row = { ...check, result }
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'e']) {
    read().save({ ...row, ...taskLinks(row, id) })
    row = read().checks[0]
  }
  assert.equal(row.taskId, 'e')
  assert.deepEqual([...row.earlierTaskIds], ['f', 'd', 'c', 'b'])
  assert.equal(checkContext(row), checkContext({ ...check, result }))
  const earlierTaskIds = [null, 'live', '', {}, 'x'.repeat(129), 'prev', 'prev']
  storage.set(key, JSON.stringify([{ ...check, taskId: 'live', earlierTaskIds }]))
  assert.deepEqual([...read().checks[0].earlierTaskIds], ['prev'])
})

test('preview checklist recovers from blocked writes and removes the last stored entry', () => {
  const { read, storage, localStorage } = fixture()
  const setItem = localStorage.setItem
  localStorage.setItem = () => {
    throw new Error('Storage unavailable')
  }
  read().save(check)
  assert.equal(read().temporary, true)
  assert.equal(storage.size, 0)
  assert.equal(read().checks[0].id, 'one')
  assert.equal(read('Other').temporary, false)
  localStorage.setItem = setItem
  read().save({ ...check, result })
  assert.equal(read().temporary, false)
  assert.deepEqual(JSON.parse(storage.get(key)), [{ ...check, result, editVersion: 1 }])
  read().remove(check.id)
  assert.equal(storage.has(key), false)
})

test('preview task context preserves original observations alongside the latest manual result', () => {
  const { checkContext } = fixture()
  const original = checkContext(check)
  assert.match(original, /Save button/)
  assert.ok(original.includes(annotation.url))
  assert.match(original, /Mobile · 390 × 844 px/)
  assert.match(original, /x=300, y=800, width=90, height=44/)
  assert.ok(original.includes(annotation.note))
  assert.equal(original.split(annotation.note).length, 2, 'A legacy note is included once')
  assert.match(original, /Expected\nDialog closes\n\nActual\nDialog remains/)
  assert.doesNotMatch(original, /manual result/)
  const latest = checkContext({ ...check, result })
  assert.ok(latest.startsWith(original))
  assert.match(latest, /manual result · FAIL · 2026-06-02T00:00:00.000Z\nStill visible after refresh/)
})

test('preview keeps only validated local attachment references and omits them from task text', () => {
  const { read, storage, checkContext } = fixture()
  const picture = { id: 'local-image', addedAt: 1234 }
  const withImage = { ...picture, name: 'private.png', url: 'data:image/png;base64,private' }
  read().save({ ...check, taskId: 'saved-task', before: withImage, result: { ...result, image: withImage } })
  const [saved] = JSON.parse(storage.get(key))
  assert.deepEqual(saved.before, picture)
  assert.deepEqual(saved.result.image, picture)
  assert.equal(saved.taskId, 'saved-task')
  assert.equal(checkContext(saved), checkContext({ ...check, result }))

  let editVersion = 0
  for (const image of [
    null,
    'invalid',
    { ...picture, id: '' },
    { ...picture, addedAt: Number.MAX_SAFE_INTEGER },
  ]) {
    read().save({ ...check, taskId: ' ', before: image, result: { ...result, image } })
    assert.deepEqual(JSON.parse(storage.get(key)), [{ ...check, result, editVersion: ++editVersion }])
  }
})

test('restoring the same text cannot authorize a stale write even before the first storage event', () => {
  const { read, checkContext } = fixture()
  const other = { ...check, id: 'other' }
  read().save(other)
  read().save(check)
  const held = read()
  read().save({ ...check, actual: 'Different' })
  read().save(check)
  assert.equal(held.current(), false)
  assert.equal(held.save({ ...check, result }), undefined)
  const [restored, untouched] = read().checks
  assert.deepEqual(structuredClone(restored), { ...check, editVersion: 2 })
  assert.deepEqual(structuredClone(untouched), other)
  assert.equal(checkContext(restored), checkContext(check))
})

test('preview caps saved checks and detects stale snapshots before storage events arrive', () => {
  const { read, storage, checkLimit } = fixture()
  storage.set(
    key,
    JSON.stringify(Array.from({ length: checkLimit + 1 }, (_, i) => ({ ...check, id: String(i) }))),
  )
  const snapshot = read()
  assert.equal(snapshot.checks.length, checkLimit)
  assert.equal(snapshot.current(), true)
  storage.delete(key)
  assert.equal(snapshot.current(), false)
  snapshot.save(check)
  assert.equal(storage.has(key), false, 'An old instance must not resurrect deleted checks')
  read().save({ ...check, result })
  snapshot.remove('0')
  assert.deepEqual(JSON.parse(storage.get(key)), [{ ...check, result }])
})

test('preview rejects obsolete in-memory instances and rechecks the base before a smaller retry', () => {
  const { read, storage, localStorage } = fixture()
  const write = localStorage.setItem
  read().save(check)
  localStorage.setItem = () => {
    throw new Error('Quota exceeded')
  }
  read().save({ ...check, worker: 'first' })
  const old = read()
  old.save({ ...check, worker: 'second' })
  localStorage.setItem = write
  assert.equal(old.current(), false)
  old.remove(check.id)
  assert.equal(read().checks[0].worker, 'second')
  const peer = { ...check, result, taskId: 'original-task' }
  localStorage.setItem = () => {
    write(key, JSON.stringify([peer]))
    localStorage.setItem = write
    throw new Error('Quota exceeded')
  }
  const withImage = { ...check, before: { id: 'new-picture', addedAt: 123 } }
  assert.equal(read().save(withImage, check), undefined)
  assert.deepEqual(JSON.parse(storage.get(key)), [peer])
  assert.equal(read().current(), false)
})
