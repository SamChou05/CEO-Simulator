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
  entryPoints: [fileURLToPath(new URL('../src/frontends/designerStore.ts', import.meta.url))],
  bundle: true,
  format: 'iife',
  globalName: 'designerStore',
  write: false,
})
const source = outputFiles[0].text
const { readCopy } = await import(
  'data:text/javascript,' + encodeURIComponent(source + '\nexport const { readCopy } = designerStore')
)

const copy = (extra = {}) => ({
  id: randomUUID(),
  scope: 'today',
  kind: 'full',
  text: 'Draft',
  updated: 1,
  ...extra,
})

test('validates designer kinds, bounds and exact draft text', () => {
  const ending = ' \r\n🧪e\u0301\ud800 '
  const limit = 'x'.repeat(4000 - ending.length) + ending
  for (const kind of ['full', 'tools', 'routine']) {
    const prompt = copy({ kind, text: limit })
    assert.deepEqual(readCopy(prompt), prompt)
    assert.equal(readCopy({ ...prompt, text: limit + 'x' }), undefined)
    assert.deepEqual(readCopy({ ...prompt, text: ' \t ' }), { ...prompt, text: ' \t ' })
  }
  for (const [kind, max] of [
    ['proposal', 160000],
    ['layout', 4000000],
  ]) {
    const draft = copy({ kind, scope: 'custom-' + randomUUID(), text: 'x'.repeat(max) })
    assert.deepEqual(readCopy(draft), draft)
    assert.equal(readCopy({ ...draft, text: draft.text + 'x' }), undefined)
  }
  assert.equal(readCopy(copy({ kind: 'proposal', scope: 'coding:demo' })), undefined)
  const design = copy({ kind: 'design', text: 'x'.repeat(4000000 - ending.length) + ending })
  assert.deepEqual(readCopy(design), design)
  assert.equal(readCopy({ ...design, text: design.text + 'x' }), undefined)
  const raw = copy({ kind: 'design', text: ' \nNot parsed by storage\n ' })
  assert.deepEqual(readCopy(raw), raw)
  const snapshot = readCopy(raw)
  raw.text = 'Later edit'
  assert.equal(snapshot.text, ' \nNot parsed by storage\n ')
})

test('accepts scoped project IDs and rejects malformed records without reading accessors', () => {
  const row = copy()
  for (const scope of [
    'content',
    'operations',
    `custom-${randomUUID()}`,
    'coding:demo',
    'coding:project / branch:β 🔭',
    `coding:${'🧪'.repeat(256)}`,
  ])
    assert.deepEqual(readCopy({ ...row, scope }), { ...row, scope })

  for (const value of [
    null,
    [],
    { ...row, extra: undefined },
    { ...row, id: '11111111-1111-1111-8111-111111111111' },
    { ...row, kind: 'preview' },
    { ...row, text: '' },
    { ...row, text: 0 },
    { ...row, updated: 0 },
    { ...row, updated: -1 },
    { ...row, updated: 0.5 },
    { ...row, updated: Number.MAX_SAFE_INTEGER + 1 },
    { ...row, scope: 'coding' },
    { ...row, scope: 'coding:' },
    { ...row, scope: 'coding: ' },
    { ...row, scope: 'coding:project\n' },
    { ...row, scope: 'coding:project\u007f' },
    { ...row, scope: 'coding:project\u202e' },
    { ...row, scope: 'coding:project\ud800' },
    { ...row, scope: `coding:${'🧪'.repeat(256)}x` },
    { ...row, scope: 'custom-unknown' },
  ])
    assert.equal(readCopy(value), undefined)
  assert.deepEqual(readCopy({ ...row, updated: Number.MAX_SAFE_INTEGER }), {
    ...row,
    updated: Number.MAX_SAFE_INTEGER,
  })

  let accessed = false
  const accessor = {
    ...row,
    get text() {
      accessed = true
      return 'Unexpected side effect'
    },
  }
  assert.equal(readCopy(accessor), undefined)
  assert.equal(accessed, false)
})

async function launch(t, start) {
  try {
    return await start()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for designer draft storage checks')
  }
}

async function prepare(context) {
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await context.addInitScript({ content: source + '\nglobalThis.designerStore = designerStore' })
  return context
}

async function browserContext(t) {
  const browser = await launch(t, () => chromium.launch())
  if (!browser) return
  t.after(() => browser.close())
  return prepare(await browser.newContext({ offline: true }))
}

async function designerPage(context) {
  const page = await context.newPage()
  await page.goto('https://relay.invalid/')
  return page
}

const write = (page, next, expected) =>
  page.evaluate(({ next, expected }) => designerStore.writeCopy(next, expected), { next, expected })
const remove = (page, expected) => page.evaluate((draft) => designerStore.deleteCopy(draft), expected)
const list = (page, scope) => page.evaluate((key) => designerStore.listCopies(key), scope)

test('persists designer copies by exact scope across a browser restart', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'relay-designer-store-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  const open = () => chromium.launchPersistentContext(profile, { offline: true })
  let context = await launch(t, open)
  if (!context) return
  const prompt = copy({ text: '  Unsent prompt\r\n\t\ud800 ' })
  const preview = copy({ kind: 'design', text: ' '.repeat(180000) + '{draft}\r\n', updated: 2 })
  const routine = copy({ kind: 'routine', text: 'Revise the routine description', updated: 3 })
  const tools = copy({ scope: 'coding:release', kind: 'tools' })
  const other = copy({ scope: 'coding:release:branch', kind: 'tools' })
  const personal = copy({ scope: `custom-${randomUUID()}`, kind: 'design' })
  const proposal = copy({ scope: personal.scope, kind: 'proposal', text: 'P'.repeat(8500), updated: 5 })
  const layout = copy({ scope: tools.scope, kind: 'layout', text: 'L'.repeat(9800), updated: 6 })
  try {
    await prepare(context)
    const page = await designerPage(context)
    assert.deepEqual(
      await Promise.all(
        [prompt, preview, routine, tools, other, personal, proposal, layout].map((item) => write(page, item)),
      ),
      [true, true, true, true, true, true, true, true],
    )
    await context.close()
    context = await open()
    await prepare(context)
    const reopened = await designerPage(context)
    assert.deepEqual(await list(reopened, 'today'), [routine, preview, prompt])
    assert.deepEqual(await list(reopened, tools.scope), [layout, tools])
    assert.deepEqual(await list(reopened, other.scope), [other])
    assert.deepEqual(await list(reopened, personal.scope), [proposal, personal])
    assert.deepEqual(await list(reopened, 'content'), [])
    assert.deepEqual(await reopened.evaluate(() => indexedDB.databases()), [
      { name: 'relay-designer', version: 1 },
    ])
  } finally {
    await context.close()
  }
})

test('rejects duplicate, stale and retargeted changes in transactions across tabs', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const [first, second] = await Promise.all([designerPage(context), designerPage(context)])
  const original = copy()
  const a = { ...original, updated: 2, text: 'First edit' }
  const b = { ...original, updated: 2, text: 'Second edit' }
  assert.equal(await write(first, original), true)
  assert.equal(await write(second, a), false)
  assert.equal(await write(second, { ...a, scope: 'operations' }), false)
  assert.equal(await write(second, { ...a, scope: 'operations' }, original), false)
  assert.equal(await write(second, a, { ...original, kind: 'tools' }), false)
  assert.equal(await write(second, { ...a, kind: 'layout' }, original), false)
  assert.equal(await write(second, { ...a, updated: 1 }, original), false)
  assert.equal(await remove(second, { ...original, scope: 'operations' }), false)

  const accepted = await Promise.all([write(first, a, original), write(second, b, original)])
  assert.equal(accepted.filter(Boolean).length, 1)
  const [winner, loser] = accepted[0] ? [a, b] : [b, a]
  assert.deepEqual(await list(first, 'today'), [winner])
  assert.equal(await remove(second, original), false)
  assert.equal(await remove(second, loser), false)

  const latest = { ...winner, updated: 3, text: 'Next edit' }
  const race = await Promise.all([write(first, latest, winner), remove(second, winner)])
  assert.equal(race.filter(Boolean).length, 1)
  if (race[0]) {
    assert.deepEqual(await list(second, 'today'), [latest])
    assert.equal(await remove(first, latest), true)
  }
  assert.equal(await write(second, latest, winner), false)
  assert.deepEqual(await list(second, 'today'), [])
  assert.deepEqual(await list(second, 'operations'), [])
})

test('reads only the requested index scope and rejects storage failures', async (t) => {
  const context = await browserContext(t)
  if (!context) return
  const page = await designerPage(context)
  const good = copy()
  const corrupt = copy({ scope: 'operations' })
  assert.equal(await write(page, good), true)
  await assert.rejects(list(page, 'coding'), /Invalid designer draft scope/)
  await assert.rejects(write(page, { ...good, kind: 'unknown' }), /Invalid designer draft/)
  await page.evaluate(
    (item) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('relay-designer', 1)
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction('copies', 'readwrite')
          tx.onabort = () => {
            db.close()
            reject(tx.error)
          }
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.objectStore('copies').put({ ...item, text: null })
        }
      }),
    corrupt,
  )

  const listing = await page.evaluate(async () => {
    const original = IDBIndex.prototype.getAll
    const allRows = IDBObjectStore.prototype.getAll
    const scopes = []
    IDBIndex.prototype.getAll = function (scope) {
      scopes.push(scope)
      return original.call(this, scope)
    }
    IDBObjectStore.prototype.getAll = function () {
      throw new Error('Read through the scope index.')
    }
    try {
      return { rows: await designerStore.listCopies('today'), scopes }
    } finally {
      IDBIndex.prototype.getAll = original
      IDBObjectStore.prototype.getAll = allRows
    }
  })
  assert.deepEqual(listing, { rows: [good], scopes: ['today'] })
  await assert.rejects(list(page, 'operations'), /saved designer draft could not be read/)
  await assert.rejects(write(page, corrupt), /saved designer draft could not be read/)
  await assert.rejects(remove(page, corrupt), /saved designer draft could not be read/)

  await assert.rejects(
    page.evaluate(async (value) => {
      const original = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args) {
        const request = original.apply(this, args)
        request.addEventListener('success', () => this.transaction.abort())
        return request
      }
      try {
        await designerStore.writeCopy({ ...value, updated: 2, text: 'Interrupted' }, value)
      } finally {
        IDBObjectStore.prototype.put = original
      }
    }, good),
    /Designer draft storage was interrupted|AbortError/,
  )
  assert.deepEqual(await list(page, 'today'), [good])

  await page.evaluate(() =>
    Object.defineProperty(window, 'indexedDB', {
      get: () => {
        throw new DOMException('Storage denied', 'SecurityError')
      },
    }),
  )
  await assert.rejects(list(page, 'today'), /Storage denied/)
  await assert.rejects(write(page, copy()), /Storage denied/)
  await assert.rejects(remove(page, good), /Storage denied/)
})
