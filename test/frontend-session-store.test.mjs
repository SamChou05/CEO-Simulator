import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/frontends/sessionStore.ts', import.meta.url))],
  bundle: true,
  format: 'iife',
  globalName: 'sessionStore',
  write: false,
})

async function launch(t, start) {
  try {
    return await start()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for IndexedDB session storage checks')
  }
}

async function prepare(context) {
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await context.addInitScript({ content: outputFiles[0].text + '\nglobalThis.sessionStore = sessionStore' })
  return context
}

async function browserContext(t) {
  const browser = await launch(t, () => chromium.launch())
  if (!browser) return
  t.after(() => browser.close())
  return prepare(await browser.newContext({ offline: true }))
}

async function workspacePage(context) {
  const page = await context.newPage()
  await page.goto('https://relay.invalid/')
  return page
}

const session = (extra = {}) => ({
  id: randomUUID(),
  app: 'Tracker',
  signature: JSON.stringify({ name: 'Tracker', summary: '', source: 'original', apis: [] }),
  checkpoint: JSON.stringify([{ name: 'Local draft' }]),
  updated: 1,
  ...extra,
})
const recordCheckpoint = (records, root = []) => JSON.stringify({ version: 1, root, records })

const put = (page, space, value) =>
  page.evaluate(({ space, value }) => sessionStore.putSession(space, value), { space, value })
const remove = (page, space, value) =>
  page.evaluate(({ space, value }) => sessionStore.removeSession(space, value), { space, value })
const list = (page, space) => page.evaluate((scope) => sessionStore.listSessions(scope), space)

const writeRawSessions = (page, rows, version) =>
  page.evaluate(
    ({ rows, version }) =>
      new Promise((resolve, reject) => {
        const request = version
          ? indexedDB.open('relay-frontend-sessions', version)
          : indexedDB.open('relay-frontend-sessions')
        request.onupgradeneeded = () => {
          request.result
            .createObjectStore('sessions', { keyPath: ['space', 'id'] })
            .createIndex('space', 'space')
        }
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction('sessions', 'readwrite')
          tx.onabort = () => {
            db.close()
            reject(tx.error)
          }
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          const store = tx.objectStore('sessions')
          for (const row of rows) store.put(row)
        }
      }),
    { rows, version },
  )

test('persists exact snapshots across a browser restart and isolates tabs and workspace scopes', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-frontend-sessions-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  const open = () => chromium.launchPersistentContext(profile, { offline: true })
  let context = await launch(t, open)
  if (!context) return
  const coding = 'coding:' + randomUUID()
  const custom = 'custom-' + randomUUID()
  const rest = ' \t\r\n🧪e\u0301\ud800 '
  const base = session()
  const buildSignature = (source) => JSON.stringify({ name: base.app, summary: '', source, apis: [] })
  const signature = buildSignature('x'.repeat(512000 - buildSignature(rest).length) + rest)
  const buildCheckpoint = (text) => JSON.stringify([{ text }])
  const checkpoint = buildCheckpoint('y'.repeat(131072 - buildCheckpoint(rest).length) + rest)
  const original = { ...base, signature, checkpoint }
  const old = session({ checkpoint: '[]', updated: 0 })
  const code = { ...base, app: 'Coding tracker', updated: 2 }
  const demo = { ...base, app: 'Demo tracker', updated: 3 }
  const unreviewed = session({
    checkpoint: recordCheckpoint(
      [
        ['agenda-3', 'done', false],
        ['agenda-1', 'notes', { text: 'Previously filtered' }],
        ['agenda-3', 'notes', ['Follow up', 0]],
      ],
      [['agenda-1', 'agenda-3']],
    ),
    updated: 5,
  })
  const reviewed = { ...unreviewed, reviewed: true }
  try {
    await prepare(context)
    const [first, second] = await Promise.all([workspacePage(context), workspacePage(context)])
    const next = { ...base, id: await second.evaluate(() => crypto.randomUUID()), updated: 4 }
    await writeRawSessions(first, [{ space: 'today', ...old }], 1)
    assert.equal(signature.length, 512000)
    assert.equal(checkpoint.length, 131072)
    assert.deepEqual(
      await Promise.all([
        put(first, 'today', original),
        put(second, 'today', next),
        put(first, coding, code),
        put(second, 'coding:demo', demo),
        put(first, custom, base),
        put(first, 'today', reviewed),
      ]),
      [true, true, true, true, true, true],
    )
    assert.equal(await put(second, 'today', { ...reviewed, updated: 6, checkpoint: '["Replaced"]' }), false)
    assert.equal(await put(second, 'today', { ...unreviewed, updated: 6 }), false)
    assert.equal(await put(second, 'today', { ...next, updated: 6, reviewed: true }), false)
    assert.equal(await remove(second, 'today', unreviewed), false)
    await assert.rejects(writeRawSessions(second, [{ space: 'today', ...unreviewed }], 1), /VersionError/)
    await context.close()
    context = await open()
    await prepare(context)
    const reopened = await workspacePage(context)
    assert.deepEqual(await list(reopened, 'today'), [reviewed, next, original, old])
    assert.deepEqual(await list(reopened, coding), [code])
    assert.deepEqual(await list(reopened, 'coding:demo'), [demo])
    assert.deepEqual(await list(reopened, custom), [base])
    assert.deepEqual(await list(reopened, 'content'), [])
    assert.equal(await put(reopened, 'coding', base), false)
    await assert.rejects(list(reopened, 'coding'), /Invalid workspace session scope/)
    const newer = { ...next, updated: 6 }
    assert.equal(await put(reopened, 'today', { ...newer, reviewed: true }), false)
    assert.equal(await put(reopened, 'today', newer), true)
    assert.equal(await put(reopened, 'today', { ...unreviewed, updated: 9 }), false)
    assert.equal(await remove(reopened, 'today', { ...reviewed, updated: 4 }), false)
    assert.equal(await remove(reopened, 'today', unreviewed), false)
    assert.equal(await remove(reopened, 'today', reviewed), true)
    assert.deepEqual(await list(reopened, 'today'), [newer, original, old])
  } finally {
    await context.close()
  }
})

test('serializes competing writes and revision-checked deletes across tabs', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const [first, second] = await Promise.all([workspacePage(context), workspacePage(context)])
  const space = 'operations'
  const initial = session()
  const changeA = { ...initial, updated: 2, checkpoint: '["A"]' }
  const changeB = { ...initial, updated: 2, checkpoint: '["B"]' }
  assert.equal(await put(first, space, initial), true)
  const accepted = await Promise.all([put(first, space, changeA), put(second, space, changeB)])
  assert.equal(accepted.filter(Boolean).length, 1)
  const winner = accepted[0] ? changeA : changeB
  const loser = accepted[0] ? changeB : changeA
  assert.deepEqual(await list(second, space), [winner])
  assert.equal(await put(first, space, initial), false)
  assert.equal(await put(first, space, winner), false)
  assert.equal(await remove(second, space, initial), false)
  assert.equal(await remove(second, space, loser), false)

  const newest = { ...winner, updated: 3, checkpoint: '["New"]' }
  const [, written] = await Promise.all([remove(first, space, winner), put(second, space, newest)])
  assert.equal(written, true)
  assert.deepEqual(await list(first, space), [newest])
  assert.equal(await remove(first, space, winner), false)
  const removed = await Promise.all([remove(first, space, newest), remove(second, space, newest)])
  assert.equal(removed.filter(Boolean).length, 1)
  assert.deepEqual(await list(second, space), [])

  const automatic = session({ checkpoint: recordCheckpoint([['agenda-2', 'done', true]]) })
  const reviewed = { ...automatic, reviewed: true }
  const classifications = await Promise.all([put(first, space, automatic), put(second, space, reviewed)])
  assert.equal(classifications.filter(Boolean).length, 1)
  const [saved, rejected] = classifications[0] ? [automatic, reviewed] : [reviewed, automatic]
  assert.deepEqual(await list(first, space), [saved])
  assert.equal(await put(second, space, { ...rejected, updated: 10 }), false)
  assert.equal(await remove(second, space, rejected), false)
  assert.equal(await remove(first, space, saved), true)
})

test('validates stored records and reports failed reads and writes without changing saved data', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await workspacePage(context)
  const base = session()
  for (const invalid of [
    { ...base, id: 'bad-id' },
    { ...base, app: false },
    { ...base, updated: -1 },
    { ...base, signature: '[]' },
    { ...base, signature: JSON.stringify({ text: 'x'.repeat(512000) }) },
    { ...base, checkpoint: '{"name":"not an array"}' },
    { ...base, checkpoint: JSON.stringify(['x'.repeat(131072)]) },
    { ...base, checkpoint: '[malformed' },
    { ...base, checkpoint: recordCheckpoint([]) },
    {
      ...base,
      checkpoint: recordCheckpoint([
        ['r', 'notes', 0],
        ['r', 'notes', 1],
      ]),
    },
    { ...base, checkpoint: recordCheckpoint([['r', ' notes', 0]]) },
    { ...base, checkpoint: recordCheckpoint([['🧪'.repeat(65), 'notes', 0]]) },
    { ...base, checkpoint: recordCheckpoint([['r', 'notes', 'x'.repeat(131072)]]) },
    { ...base, checkpoint: '{"version":1,"root":[],"records":[["r","notes",1e999]]}' },
    { ...base, reviewed: false },
    { ...base, reviewed: 'true' },
    { ...base, reviewed: undefined },
  ])
    assert.equal(await put(page, 'today', invalid), false)
  assert.deepEqual(await list(page, 'today'), [])
  assert.equal(await put(page, 'today', base), true)

  const result = await page.evaluate(async (value) => {
    const original = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      const request = original.apply(this, args)
      request.addEventListener('success', () => this.transaction.abort())
      return request
    }
    try {
      return await sessionStore.putSession('today', { ...value, updated: 2 })
    } finally {
      IDBObjectStore.prototype.put = original
    }
  }, base)
  assert.equal(result, false)
  assert.deepEqual(await list(page, 'today'), [base])

  const broken = session()
  const brokenReview = session()
  await writeRawSessions(page, [
    {
      space: 'operations',
      ...broken,
      checkpoint: recordCheckpoint([
        ['r', 'notes', 0],
        ['r', 'notes', 1],
      ]),
    },
    { space: 'coding:demo', ...brokenReview, reviewed: undefined },
  ])
  await assert.rejects(list(page, 'operations'), /saved workspace session could not be read/)
  assert.equal(await put(page, 'operations', { ...broken, updated: 2 }), false)
  assert.equal(await remove(page, 'operations', broken), false)
  await assert.rejects(list(page, 'operations'), /saved workspace session could not be read/)
  await assert.rejects(list(page, 'coding:demo'), /saved workspace session could not be read/)
  assert.equal(await put(page, 'coding:demo', { ...brokenReview, updated: 2 }), false)
  assert.equal(await put(page, 'coding:demo', { ...brokenReview, updated: 2, reviewed: true }), false)
  assert.equal(await remove(page, 'coding:demo', { ...brokenReview, reviewed: true }), false)
  assert.equal(await remove(page, 'coding:demo', brokenReview), false)
  await assert.rejects(list(page, 'coding:demo'), /saved workspace session could not be read/)
  assert.deepEqual(await list(page, 'today'), [base])
  await page.evaluate(() =>
    Object.defineProperty(window, 'indexedDB', {
      get: () => {
        throw new DOMException('Storage denied', 'SecurityError')
      },
    }),
  )
  await assert.rejects(list(page, 'today'), /Storage denied/)
  assert.equal(await put(page, 'today', base), false)
  assert.equal(await remove(page, 'today', base), false)
})
