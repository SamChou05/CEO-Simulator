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
  entryPoints: [fileURLToPath(new URL('../src/routines/setupStore.ts', import.meta.url))],
  bundle: true,
  format: 'iife',
  globalName: 'setupStore',
  write: false,
})
const source = outputFiles[0].text
const { readSetup } = await import(
  'data:text/javascript,' + encodeURIComponent(source + '\nexport const { readSetup } = setupStore')
)

const routine = { name: '', instructions: '  Outline\r\n\ud800 ', fields: ['', 'Notes', ''] }
const routineSetup = { prompt: 'Plan a recap', proposal: true, routine }
const appSetup = { prompt: '', appName: '', space: `custom-${randomUUID()}` }

test('canonicalizes legacy setups without changing unfinished text or sharing references', () => {
  const raw = { ...routineSetup, appName: undefined, space: undefined, routine: structuredClone(routine) }
  const copy = readSetup(raw)
  assert.deepEqual(copy, routineSetup)
  raw.routine.name = 'Renamed'
  raw.routine.fields[0] = 'Changed'
  assert.deepEqual(copy, routineSetup)
  assert.deepEqual(readSetup({ prompt: '', proposal: undefined }), { prompt: '' })
  assert.deepEqual(readSetup(appSetup), appSetup)
})

test('rejects invalid legacy setup shapes without invoking accessors', () => {
  const invalid = [
    null,
    [],
    {},
    { prompt: 0 },
    { prompt: '🧪'.repeat(2001) },
    { prompt: '', proposal: false },
    { prompt: '', extra: undefined },
    JSON.parse('{"prompt":"","__proto__":{}}'),
    { ...appSetup, appName: null },
    { ...appSetup, appName: '🧪'.repeat(25) },
    { ...appSetup, routine },
    { ...appSetup, space: 'custom-unknown' },
    { ...appSetup, space: 'custom-11111111-1111-1111-8111-111111111111' },
    { ...appSetup, space: `CUSTOM-${randomUUID()}` },
    { ...routineSetup, routine: null },
    { ...routineSetup, routine: { ...routine, extra: 'unexpected' } },
    { ...routineSetup, routine: { ...routine, name: 'x'.repeat(49) } },
    { ...routineSetup, routine: { ...routine, instructions: 'x'.repeat(2001) } },
    { ...routineSetup, routine: { ...routine, fields: ['x'.repeat(61)] } },
    { ...routineSetup, routine: { ...routine, fields: Array(7).fill('') } },
    { ...routineSetup, routine: { ...routine, fields: Array(1) } },
    { ...routineSetup, routine: { ...routine, fields: [undefined] } },
    { ...routineSetup, routine: { ...routine, fields: [] } },
  ]
  for (const value of invalid) assert.equal(readSetup(value), undefined)

  let invoked = false
  const accessor = {
    get prompt() {
      invoked = true
      return ''
    },
  }
  assert.equal(readSetup(accessor), undefined)
  assert.equal(invoked, false)
})

async function launch(t, start) {
  try {
    return await start()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for workspace setup storage checks')
  }
}

async function prepare(context) {
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await context.addInitScript({ content: source + '\nglobalThis.setupStore = setupStore' })
  return context
}

async function browserContext(t) {
  const browser = await launch(t, () => chromium.launch())
  if (!browser) return
  t.after(() => browser.close())
  return prepare(await browser.newContext({ offline: true }))
}

async function setupPage(context) {
  const page = await context.newPage()
  await page.goto('https://relay.invalid/')
  return page
}

const draft = (setup, updated = 1) => ({ id: randomUUID(), updated, setup })
const write = (page, next, expected) =>
  page.evaluate(({ next, expected }) => setupStore.writeSetup(next, expected), { next, expected })
const remove = (page, expected) => page.evaluate((setup) => setupStore.deleteSetup(setup), expected)
const list = (page) => page.evaluate(() => setupStore.listSetups())

test('persists independent unfinished routine and app setups across a browser restart', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-setup-store-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  const open = () => chromium.launchPersistentContext(profile, { offline: true })
  let context = await launch(t, open)
  if (!context) return
  const ending = ' \r\n🧪e\u0301\ud800 '
  const atLimit = (length) => 'x'.repeat(length - ending.length) + ending
  const writing = draft({
    ...routineSetup,
    prompt: atLimit(4000),
    routine: { name: atLimit(48), instructions: atLimit(2000), fields: ['', atLimit(60), '', '', '', ''] },
  })
  const app = draft({ ...appSetup, prompt: atLimit(4000), appName: atLimit(48) }, 2)
  try {
    await prepare(context)
    const page = await setupPage(context)
    assert.deepEqual(await Promise.all([write(page, writing), write(page, app)]), [true, true])
    await context.close()
    context = await open()
    await prepare(context)
    const reopened = await setupPage(context)
    assert.deepEqual(await list(reopened), [app, writing])
    assert.deepEqual(await reopened.evaluate(() => indexedDB.databases()), [
      { name: 'relay-setups', version: 1 },
    ])
  } finally {
    await context.close()
  }
})

test('checks complete revisions across tabs for creation, updates and deletion', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const [first, second] = await Promise.all([setupPage(context), setupPage(context)])
  const initial = draft(routineSetup)
  const unrelated = draft(appSetup, 0)
  assert.deepEqual(await Promise.all([write(first, initial), write(second, unrelated)]), [true, true])
  const a = { ...initial, updated: 2, setup: { ...routineSetup, routine: { ...routine, name: 'First tab' } } }
  const b = {
    ...initial,
    updated: 2,
    setup: { ...routineSetup, routine: { ...routine, name: 'Second tab' } },
  }
  assert.equal(await write(second, a), false)
  assert.equal(await write(second, { ...a, id: unrelated.id }, initial), false)
  assert.equal(await write(second, initial, initial), false)
  assert.equal(await write(second, { ...a, updated: 0 }, initial), false)
  assert.equal(await write(second, a, { ...initial, setup: { ...routineSetup, proposal: undefined } }), false)
  const reordered = {
    setup: { ...routineSetup, appName: undefined, space: undefined },
    updated: 1,
    id: initial.id,
  }
  const accepted = await Promise.all([write(first, a, initial), write(second, b, reordered)])
  assert.equal(accepted.filter(Boolean).length, 1)
  const [winner, loser] = accepted[0] ? [a, b] : [b, a]
  assert.deepEqual(await list(first), [winner, unrelated])
  assert.equal(await remove(second, loser), false)
  assert.equal(await remove(second, initial), false)

  const newest = { ...winner, updated: 3, setup: { ...winner.setup, space: `custom-${randomUUID()}` } }
  const race = await Promise.all([write(first, newest, winner), remove(second, winner)])
  assert.equal(race.filter(Boolean).length, 1)
  if (race[0]) {
    assert.deepEqual(await list(second), [newest, unrelated])
    assert.equal(await remove(second, newest), true)
  }
  assert.deepEqual(await list(first), [unrelated])
  assert.equal(await write(second, newest, winner), false)
  assert.equal(await remove(second, winner), false)
})

test('rejects blocked storage, aborted writes and malformed stored rows', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await setupPage(context)
  const initial = draft(routineSetup)
  await assert.rejects(write(page, { ...initial, updated: 0.5 }), /Invalid workspace setup draft/)
  await assert.rejects(write(page, { ...initial, id: 'not-a-uuid' }), /Invalid workspace setup draft/)
  await assert.rejects(
    write(page, { ...initial, setup: { ...routineSetup, appName: '' } }),
    /Invalid workspace setup draft/,
  )
  assert.equal(await write(page, initial), true)

  await assert.rejects(
    page.evaluate(async () => {
      const original = IDBFactory.prototype.open
      IDBFactory.prototype.open = function () {
        const request = {}
        queueMicrotask(() => request.onblocked())
        return request
      }
      try {
        await setupStore.listSetups()
      } finally {
        IDBFactory.prototype.open = original
      }
    }),
    /Workspace setup storage is busy/,
  )

  await assert.rejects(
    page.evaluate(async (value) => {
      const original = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args) {
        const request = original.apply(this, args)
        request.addEventListener('success', () => this.transaction.abort())
        return request
      }
      try {
        await setupStore.writeSetup({ ...value, updated: 2 }, value)
      } finally {
        IDBObjectStore.prototype.put = original
      }
    }, initial),
    /Workspace setup storage was interrupted|AbortError/,
  )
  assert.deepEqual(await list(page), [initial])

  const corrupt = draft(appSetup)
  await page.evaluate(
    (value) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('relay-setups', 1)
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction('setups', 'readwrite')
          tx.onabort = () => {
            db.close()
            reject(tx.error)
          }
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.objectStore('setups').put({ ...value, setup: { ...value.setup, space: 'custom-unknown' } })
        }
      }),
    corrupt,
  )
  await assert.rejects(list(page), /saved workspace setup could not be read/)
  await assert.rejects(write(page, corrupt), /saved workspace setup could not be read/)
  await assert.rejects(remove(page, corrupt), /saved workspace setup could not be read/)

  await page.evaluate(() =>
    Object.defineProperty(window, 'indexedDB', {
      get: () => {
        throw new DOMException('Storage denied', 'SecurityError')
      },
    }),
  )
  await assert.rejects(list(page), /Storage denied/)
  await assert.rejects(write(page, draft(appSetup)), /Storage denied/)
  await assert.rejects(remove(page, initial), /Storage denied/)
})
