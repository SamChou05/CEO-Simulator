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

const put = (page, space, value) =>
  page.evaluate(({ space, value }) => sessionStore.putSession(space, value), { space, value })
const remove = (page, space, value) =>
  page.evaluate(({ space, value }) => sessionStore.removeSession(space, value), { space, value })
const list = (page, space) => page.evaluate((scope) => sessionStore.listSessions(scope), space)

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
  const old = session({ updated: 0 })
  const code = { ...base, app: 'Coding tracker', updated: 2 }
  const demo = { ...base, app: 'Demo tracker', updated: 3 }
  try {
    await prepare(context)
    const [first, second] = await Promise.all([workspacePage(context), workspacePage(context)])
    const next = { ...base, id: await second.evaluate(() => crypto.randomUUID()), updated: 4 }
    assert.equal(signature.length, 512000)
    assert.equal(checkpoint.length, 131072)
    assert.deepEqual(
      await Promise.all([
        put(first, 'today', original),
        put(second, 'today', next),
        put(second, 'today', old),
        put(first, coding, code),
        put(second, 'coding:demo', demo),
        put(first, custom, base),
      ]),
      [true, true, true, true, true, true],
    )
    await context.close()
    context = await open()
    await prepare(context)
    const reopened = await workspacePage(context)
    assert.deepEqual(await list(reopened, 'today'), [next, original, old])
    assert.deepEqual(await list(reopened, coding), [code])
    assert.deepEqual(await list(reopened, 'coding:demo'), [demo])
    assert.deepEqual(await list(reopened, custom), [base])
    assert.deepEqual(await list(reopened, 'content'), [])
    assert.equal(await put(reopened, 'coding', base), false)
    await assert.rejects(list(reopened, 'coding'), /Invalid workspace session scope/)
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
  await page.evaluate(
    (value) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('relay-frontend-sessions', 1)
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
          tx.objectStore('sessions').put({ space: 'operations', ...value, checkpoint: { unexpected: true } })
        }
      }),
    broken,
  )
  await assert.rejects(list(page, 'operations'), /saved workspace session could not be read/)
  assert.equal(await put(page, 'operations', { ...broken, updated: 2 }), false)
  assert.equal(await remove(page, 'operations', broken), false)
  await assert.rejects(list(page, 'operations'), /saved workspace session could not be read/)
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
