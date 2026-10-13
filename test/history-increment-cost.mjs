// node test/history-increment-cost.mjs [--smoke] [--legacy] — local disk, synthetic records, no HTTP or rendering.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { build } from 'esbuild'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'
import { recordLookup, prepareLookup } from '../server/project-lookup.mjs'
import { commandCompleted } from '../server/attempt-commands.mjs'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
    contents: "export {activityRows} from './work/projection'",
  },
  bundle: true,
  format: 'esm',
  write: false,
})
const { activityRows } = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))
const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
const now = () => performance.now()
const bytes = (s) => Buffer.byteLength(s, 'utf8')
const start = 1700000000000
function seed(db, count, index) {
  const p = makeProject('Fixture ' + index, '/fixture/' + index, 'main')
  p.paused = true
  const w = { id: id(), name: 'Ada', role: 'Engineer', skin: 1, chat: [] }
  p.workers.push(w)
  p.notes.push({
    id: 'policy-' + index,
    at: start,
    text: 'Synthetic policy ' + index,
    decision: true,
    revision: 1,
  })
  const rows = []
  const sink = { observe: (_, e) => rows.push({ ...e, at: start + rows.length + 1 }) }
  const match = prepareLookup(p, { query: 'Synthetic' })
  const empty = prepareLookup(p, { query: 'not-found' })
  for (let i = 0; i < count; i++) {
    if (i % 5 === 0) {
      // One searchable receipt before the 200 most recent records in each project.
      recordLookup(sink, p, w, i === 0 ? match : empty)
    } else if (i % 5 === 1 || i % 5 === 2) {
      const turnId = id(),
        threadId = 'synthetic'
      const worker = { ...w, codex: threadId, run: { turn: turnId, key: id(), task: id() } }
      const aggregatedOutput = 'ok - fixture assertion passed\n'
        .repeat(110)
        .slice(0, i % 5 === 1 ? 512 : 3000)
      commandCompleted(sink, p, worker, {
        turnId,
        threadId,
        item: { id: id(), command: 'node --test fixture.mjs', aggregatedOutput, exitCode: 0 },
      })
    } else
      sink.observe(p, {
        id: id(),
        kind: 'message',
        worker: w.id,
        text: 'Sent a message to another agent',
        ref: id(),
      })
  }
  // A cached legacy lookup shares an ID with a current task. The live event wins.
  if (!index) {
    rows[5].id = rows.at(-1).id
    Object.assign(rows.at(-1), { kind: 'task', text: 'Current assignment' })
  }
  p.events = rows.slice(-200).reverse()
  db.save(p, rows)
}

function guard(snapshot, history, total) {
  const projects = snapshot.projects
  const project = (query, filter = 'Brief lookups') =>
    activityRows(projects, { query, filter, matchesAgent: () => true }, history)
  const older = project('policy-1')
  assert.equal(older.length, 1)
  assert.equal(older[0].p.name, 'Fixture 1')
  assert.equal(older[0].e.lookup.project, older[0].p.id)
  assert.equal(older[0].e.lookup.entries[0].id, 'policy-1')
  assert.ok(!older[0].p.events.some((e) => e.id === older[0].e.id))
  const live = projects
    .find((p) => p.name === 'Fixture 0')
    .events.find((e) => e.text === 'Current assignment')
  assert.ok(live)
  const all = project('', 'All')
  assert.equal(all.length, total - 1)
  assert.deepEqual(
    all.filter((r) => r.e.id === live.id).map((r) => r.e),
    [live],
  )
  assert.equal(
    project('').some((r) => r.e.id === live.id),
    false,
  )
}

// --legacy explicitly measures old builds. Never substitute an array for a delta.
const legacyOnly = process.argv.includes('--legacy')
const smoke = process.argv.includes('--smoke')
const total = smoke ? 900 : 25000
const passes = smoke ? 1 : 3
const dir = mkdtempSync(fileURLToPath(new URL('../history-increment-', import.meta.url)))
const path = join(dir, 'test.sqlite')
let db = new Store(path)
const connect = () =>
  new Coordinator(db, Object.assign(new EventEmitter(), { online: false, signedIn: false }))
const cursor = new Map(),
  cache = {}
const action = (p) => ({ type: 'history', key: id(), project: p.id })
function checkCursor(value) {
  assert.ok(typeof value === 'string' && value.trim() && value.length <= 256, 'invalid cursor')
}

// Each pass sends the same three logical requests with new request keys.
// Reading includes Coordinator validation and SQLite parsing. Encoding is separate.
async function measure(app, visit, incremental) {
  const reads = [],
    encodes = []
  let result, requestBytes, responseBytes
  for (let pass = 0; pass < passes; pass++) {
    const requests = app.projects.map((p) => ({
      ...action(p),
      ...(incremental && { incremental: true }),
      ...(incremental && cursor.has(p.id) && { after: cursor.get(p.id) }),
    }))
    requestBytes = requests.reduce((n, a) => n + bytes(JSON.stringify(a)), 0)
    const t0 = now()
    const rows = await Promise.all(requests.map((a) => app.action(a)))
    const t1 = now()
    const bodies = rows.map((result) => JSON.stringify({ result }))
    const t2 = now()
    reads.push(t1 - t0)
    encodes.push(t2 - t1)
    responseBytes = bodies.reduce((n, b) => n + bytes(b), 0)
    if (pass === passes - 1) result = bodies.map((b) => JSON.parse(b).result)
  }
  const events = result.map((r) => (incremental ? r.events : r))
  for (const list of events)
    assert.ok(Array.isArray(list), 'history protocol missing; use --legacy on pre-change builds')
  console.log(
    JSON.stringify({
      visit,
      incremental,
      events: events.map((r) => r.length),
      requestBytes,
      responseBytes,
      readMs: +median(reads).toFixed(3),
      encodeMs: +median(encodes).toFixed(3),
    }),
  )
  return result
}

async function compare(app, visit, expected, appends) {
  const full = await measure(app, visit, false)
  const delta = legacyOnly ? null : await measure(app, visit, true)
  for (const [i, p] of app.projects.entries()) {
    const key = p.id
    if (!delta) {
      cache[key] = full[i]
      continue
    }
    const row = delta[i]
    checkCursor(row.cursor)
    const baseline = !cursor.has(key) || (visit === 'reset' && p.name === 'Fixture 2')
    if (baseline) {
      assert.ok(!Object.hasOwn(row, 'base'))
      cache[key] = row.events
    } else {
      assert.equal(row.base, cursor.get(key))
      assert.deepEqual(row.events, appends?.get(key)?.toReversed() ?? [])
      cache[key] = [...row.events, ...cache[key]]
    }
    cursor.set(key, row.cursor)
    assert.deepEqual(cache[key], full[i], visit + ' sequence or payload mismatch')
  }
  assert.equal(
    full.reduce((n, r) => n + r.length, 0),
    expected,
  )
  guard(app.snapshot(), cache, expected)
}

async function fallback(app, p, after) {
  const result = await app.action({ ...action(p), incremental: true, after })
  checkCursor(result.cursor)
  assert.ok(!Object.hasOwn(result, 'base'))
  assert.deepEqual(result.events, cache[p.id])
}

try {
  for (let i = 0; i < 3; i++) seed(db, Math.floor((total + i) / 3), i)
  const app = connect()
  console.log(JSON.stringify({ total, passes, snapshotBytes: bytes(JSON.stringify(app.snapshot())) }))
  await compare(app, 'first', total)
  await compare(app, 'unchanged', total)
  const added = new Map(app.projects.map((p) => [p.id, []]))
  for (let i = 0; i < 10; i++) {
    const p = app.projects[i % 3]
    // Tied and backdated writes must still arrive in reverse insertion order.
    const e = {
      id: id(),
      at: i === 9 ? start : start + total,
      kind: 'message',
      worker: p.workers[0].id,
      text: 'Synthetic update ' + i,
    }
    added.get(p.id).push(e)
    p.events = [e, ...p.events].slice(0, 200)
    db.save(p, [e])
  }
  await compare(app, 'ten appends', total + 10, added)
  const reset = app.projects.find((p) => p.name === 'Fixture 2')
  const removed = cache[reset.id].length
  reset.events = [{ id: id(), at: start, kind: 'task', text: 'New baseline' }]
  db.save(reset, reset.events, true)
  await compare(app, 'reset', total + 10 - removed + 1)
  if (!legacyOnly && smoke) {
    const [a, b] = app.projects
    await fallback(app, a, 'invalid')
    await fallback(app, a, cursor.get(b.id))
    db.close()
    db = new Store(path)
    const next = connect()
    for (const p of next.projects) await fallback(next, p, cursor.get(p.id))
  }
} finally {
  db.close()
  rmSync(dir, { recursive: true, force: true })
}
