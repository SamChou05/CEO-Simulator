import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const entryPoints = [fileURLToPath(new URL('../src/recentThreads.ts', import.meta.url))]
const { outputFiles } = await build({ entryPoints, bundle: true, format: 'esm', write: false })
const { rememberThread, pruneThreads, resolveThread, readThreads, writeThreads } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

const key = 'relay:recent-threads:v1'
const ref = (project, worker, demo = false) => ({ project, worker, demo })
const live = ref('orbit', 'a')
const other = ref('second', 'a')
const demo = ref('example', 'a', true)

test('reopening a thread moves only its exact project, worker and mode to the front', () => {
  const sibling = ref('orbit', 'b')
  const example = { ...live, demo: true }
  const refs = [other, example, live, sibling]
  const target = { ...live, text: 'Private reply' }
  assert.deepEqual(rememberThread(refs, target), [live, other, example, sibling])
})

test('each mode retains its own 20 most recent threads even after a burst in the other mode', () => {
  let refs = []
  for (const mode of [false, true]) {
    for (let i = 0; i < 25; i++) refs = rememberThread(refs, ref('orbit', 'w' + i, mode))
  }
  assert.equal(refs.length, 40)
  for (const mode of [false, true]) {
    const expected = Array.from({ length: 20 }, (_, i) => ref('orbit', 'w' + (24 - i), mode))
    assert.deepEqual(
      refs.filter((r) => r.demo === mode),
      expected,
    )
  }
})

test('resolution requires a unique project and worker before filtering by mode or archive status', () => {
  const worker = { id: 'a', name: 'Renamed' }
  const project = { id: 'orbit', workers: [worker] }
  assert.deepEqual(resolveThread([project], live), { project, worker })
  for (const projects of [
    [project, { id: 'orbit', workers: [] }],
    [project, { ...project, demo: true }],
    [{ ...project, demo: true }],
    [{ ...project, workers: [worker, { ...worker, archived: true }] }],
    [{ ...project, workers: [{ ...worker, archived: true }] }],
  ]) {
    assert.equal(resolveThread(projects, live), undefined)
    assert.deepEqual(pruneThreads([live], projects), [])
  }
})

test('pruning removes missing or archived identities without following names across projects', () => {
  const projects = [
    {
      id: 'orbit',
      workers: [
        { id: 'a', archived: true },
        { id: 'b', name: 'a' },
      ],
    },
    { id: 'second', workers: [{ id: 'a' }] },
    { id: 'example', demo: true, workers: [{ id: 'a' }] },
  ]
  const saved = { ...demo, name: 'Private agent' }
  const refs = [saved, live, ref('orbit', 'missing'), other, ref('removed', 'a'), other]
  assert.deepEqual(pruneThreads(refs, projects), [demo, other])
  assert.deepEqual(pruneThreads(refs, []), [])
})

function storage(t, get) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous)
    else delete globalThis.sessionStorage
  })
}

test('session storage keeps only valid, distinct IDs and mode without thread or project text', (t) => {
  const data = new Map()
  storage(t, () => ({
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, value) => data.set(k, value),
    removeItem: (k) => data.delete(k),
  }))
  for (const raw of ['{', 'null', '{}', '42']) {
    data.set(key, raw)
    assert.deepEqual(readThreads(), [])
  }
  const extra = { ...live, name: 'Private project', chat: [{ text: 'Private reply' }], cwd: '/private' }
  const invalid = [null, ref('', 'a'), ref('p', 1), ref('p', 'w', 'false'), { project: 'p', worker: 'w' }]
  const mixed = [extra, ...invalid, demo, live]
  data.set(key, JSON.stringify(mixed))
  assert.deepEqual(readThreads(), [live, demo])
  data.clear()
  writeThreads(mixed)
  assert.deepEqual([...data.keys()], [key])
  assert.deepEqual(JSON.parse(data.get(key)), [live, demo])
  assert.deepEqual(readThreads(), [live, demo])
})

test('denied session storage does not prevent in-memory navigation', (t) => {
  storage(t, () => {
    throw new Error('Storage access denied')
  })
  const refs = rememberThread(readThreads(), live)
  assert.deepEqual(refs, [live])
  assert.doesNotThrow(() => writeThreads(refs))
})
