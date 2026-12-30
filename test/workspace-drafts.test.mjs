import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const routineId = 'custom-11111111-1111-4111-8111-111111111111'
const customId = 'custom-22222222-2222-4222-8222-222222222222'
const removedId = 'custom-33333333-3333-4333-8333-333333333333'
const customSpaces = [
  { id: routineId, name: 'Weekly reports', routine: true },
  { id: customId, name: 'Reading desk' },
]
const origin = 'https://relay.invalid/'
const routinePrefix = 'relay:routine-recovery:v1:'
const secret = 'Private text that must stay out of the index'
const definition = { name: 'Weekly report', instructions: secret, fields: ['Status'] }
const editor = {
  title: '  A local entry  ',
  output: secret,
  fields: [{ id: 'initial-0', label: 'Status', value: secret }],
}
const recoveryKey = (space, id) => `${routinePrefix}${space}:${id}`
const request = (scope, kind, text = secret, updated = 10) => ({
  id: randomUUID(),
  scope,
  kind,
  text,
  updated,
})

const root = fileURLToPath(new URL('..', import.meta.url))
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: {
    contents: `
      import React, { useEffect } from 'react'
      import { createRoot } from 'react-dom/client'
      import { useWorkspaceDrafts } from './src/routines/workspaceDrafts'
      import { useRoutineDraft } from './src/routines/workbench/recovery'
      import { initialVersion } from './src/routines/workbench/model'
      import { writeCopy, deleteCopy } from './src/frontends/designerStore'
      const root = createRoot(document.body)
      function Harness({ custom, enabled }) {
        const index = useWorkspaceDrafts(custom, enabled)
        const recovery = useRoutineDraft(${JSON.stringify(routineId)}, initialVersion(${JSON.stringify(definition)}))
        useEffect(() => { window.index = index; window.recovery = recovery })
        return null
      }
      window.mount = (custom, enabled) => root.render(React.createElement(Harness, { custom, enabled }))
      window.writeCopy = writeCopy
      window.deleteCopy = deleteCopy
      window.reads = { scopes: [], copyIds: [], entryKeys: [] }
      const cursor = IDBIndex.prototype.openCursor
      const get = IDBObjectStore.prototype.get
      const entry = Storage.prototype.getItem
      IDBIndex.prototype.openCursor = function (scope, ...args) {
        if (this.objectStore.name === 'copies') reads.scopes.push(scope)
        return cursor.call(this, scope, ...args)
      }
      IDBObjectStore.prototype.get = function (key, ...args) {
        if (this.name === 'copies' && this.transaction.mode === 'readonly') reads.copyIds.push(key)
        return get.call(this, key, ...args)
      }
      Storage.prototype.getItem = function (key) {
        if (key.startsWith(${JSON.stringify(routinePrefix)})) reads.entryKeys.push(key)
        return entry.call(this, key)
      }
    `,
    resolveDir: root,
  },
  bundle: true,
  write: false,
})

async function context(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for workspace draft index checks')
    return
  }
  t.after(() => browser.close())
  const context = await browser.newContext({ offline: true })
  await context.route('**/*', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><body>' }),
  )
  return context
}

async function open(context) {
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  await page.goto(origin)
  await page.addScriptTag({ content: outputFiles[0].text })
  return page
}

const mount = (page, custom = customSpaces, enabled = true) =>
  page.evaluate(({ custom, enabled }) => window.mount(custom, enabled), { custom, enabled })
const snapshot = (page) => page.evaluate(() => window.index.drafts)

test('indexes only eligible workspace metadata and ignores corrupt and superseded copies', async (t) => {
  const browser = await context(t)
  if (!browser) return
  const page = await open(browser)
  const codes = { source: secret, definitions: '[' + secret, pending: true }
  const layout = {
    name: 'Reading layout',
    summary: secret,
    panels: [],
    rules: [{ target: 'workspace', css: 'color: red' }],
  }
  const app = {
    name: 'Notes preview',
    summary: secret,
    source: 'function Workspace() { return null }',
    apis: [],
  }
  const proposal = {
    plan: { routine: definition, layout: 'columns', accent: 'teal', sources: [0] },
    base: 1,
    fieldIds: ['initial-0'],
    labels: ['Status'],
    messages: [secret],
  }
  const valid = [
    request('today', 'full'),
    request('content', 'tools'),
    request(routineId, 'routine'),
    request(routineId, 'proposal', JSON.stringify(proposal)),
    request('operations', 'design', JSON.stringify({ base: '', preview: { app, conversation: [secret] } })),
    request(customId, 'layout', JSON.stringify({ base: '', design: layout })),
    request(routineId, 'design', JSON.stringify({ base: '', code: codes })),
  ]
  const ignored = [
    request('coding:demo', 'full'),
    request(removedId, 'full'),
    request(routineId, 'tools'),
    request(routineId, 'layout', JSON.stringify({ base: '', design: layout })),
    request('today', 'routine'),
    request(customId, 'proposal', JSON.stringify(proposal)),
    request('today', 'design', JSON.stringify({ base: '', preview: { app: { name: secret } } })),
    request('today', 'layout', 'broken JSON'),
  ]
  const predecessor = randomUUID()
  const newest = randomUUID()
  const untitled = randomUUID()
  const keys = [
    [recoveryKey(routineId, predecessor), { editor: { ...editor, title: 'Superseded' }, updatedAt: 30 }],
    [recoveryKey(routineId, newest), { editor, updatedAt: 31, replaces: predecessor }],
    [recoveryKey(routineId, untitled), { editor: { ...editor, title: '  ' }, updatedAt: 32 }],
    [recoveryKey(routineId, randomUUID()), { editor: {}, updatedAt: 33, replaces: newest }],
    [recoveryKey(customId, randomUUID()), { editor, updatedAt: 34 }],
    [recoveryKey(removedId, randomUUID()), { editor, updatedAt: 35 }],
  ]
  await page.evaluate(
    async ({ rows, keys }) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      for (const row of rows) if (!(await window.writeCopy(row))) throw new Error('Unexpected copy conflict')
      for (const [key, row] of keys) localStorage.setItem(key, JSON.stringify(row))
    },
    { rows: [...valid, ...ignored], keys },
  )
  await mount(page, customSpaces, false)
  await page.waitForFunction(() => window.index?.drafts.length === 0)
  assert.deepEqual(await page.evaluate(() => window.reads.scopes), [])
  await mount(page)
  await page.waitForFunction((count) => window.index?.drafts.length === count, valid.length + 2)

  const rows = await snapshot(page)
  assert.deepEqual(
    rows.slice(0, 2).map((row) => [row.copyId, row.title]),
    [
      [untitled, 'Untitled entry'],
      [newest, 'A local entry'],
    ],
  )
  assert.deepEqual(
    valid.map(({ id }) => rows.find((row) => row.copyId === id)?.title),
    [
      'Workspace request',
      'Layout request',
      'Routine request',
      definition.name,
      app.name,
      layout.name,
      'Unfinished code',
    ],
  )
  assert.ok(rows.every((row) => row.target === 'workspace' && row.attached === false))
  assert.ok(
    rows.every(
      (row) =>
        Object.keys(row).sort().join(',') === 'attached,copyId,id,kind,space,target,title,updated,workspace',
    ),
  )
  assert.ok(!JSON.stringify(rows).includes(secret))
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length)
  assert.deepEqual(
    new Set(await page.evaluate(() => window.reads.scopes)),
    new Set(['today', 'content', 'operations', routineId, customId]),
  )

  await mount(page, [customSpaces[1]])
  await page.waitForFunction(
    (id) => window.index.drafts.length === 4 && window.index.drafts.every((row) => row.space !== id),
    routineId,
  )
  await page.evaluate(() => window.index.refresh())
  await page.waitForFunction(() => window.reads.scopes.length >= 13)
})

test('refreshes individual committed copies and recovery keys across windows', async (t) => {
  const browser = await context(t)
  if (!browser) return
  const page = await open(browser)
  const peer = await open(browser)
  await mount(page)
  await mount(peer)
  await page.waitForFunction(() => window.index?.drafts.length === 0 && window.reads.scopes.length >= 5)
  await peer.waitForFunction(() => window.index?.drafts.length === 0 && window.reads.scopes.length >= 5)
  await page.evaluate(() => {
    window.reads.scopes = []
  })
  await peer.evaluate(() => {
    window.reads.scopes = []
  })

  const row = request('content', 'full')
  assert.equal(await peer.evaluate((row) => window.writeCopy(row), row), true)
  await page.waitForFunction((id) => window.index.drafts.some((row) => row.copyId === id), row.id)
  await peer.waitForFunction((id) => window.index.drafts.some((row) => row.copyId === id), row.id)
  assert.equal(await peer.evaluate((row) => window.deleteCopy(row), row), true)
  await page.waitForFunction(() => window.index.drafts.length === 0)
  assert.deepEqual(await page.evaluate(() => window.reads.copyIds), [row.id, row.id])

  await peer.evaluate((editor) => window.recovery.write(editor, true), editor)
  const current = await peer.evaluate(() => window.recovery.recoveryId)
  assert.ok(current)
  await page.waitForFunction((id) => window.index.drafts[0]?.copyId === id, current)
  await peer.waitForFunction((id) => window.index.drafts[0]?.copyId === id, current)
  await peer.evaluate((id) => window.recovery.discard(id), current)
  await page.waitForFunction(() => window.index.drafts.length === 0)
  await peer.waitForFunction(() => window.index.drafts.length === 0)
  assert.deepEqual(await page.evaluate(() => window.reads.scopes), [])
  assert.deepEqual(
    new Set(await page.evaluate(() => window.reads.entryKeys)),
    new Set([recoveryKey(routineId, current)]),
  )
})

test('reports unavailable storage while preserving metadata from the available store', async (t) => {
  const browser = await context(t)
  if (!browser) return
  const page = await open(browser)
  const row = request('today', 'tools')
  await page.evaluate(
    async ({ row, key, editor }) => {
      await window.writeCopy(row)
      localStorage.setItem(key, JSON.stringify({ editor, updatedAt: 1 }))
      window.restoreIDB = IDBFactory.prototype.open
      IDBFactory.prototype.open = () => {
        throw new DOMException('Storage blocked', 'SecurityError')
      }
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    },
    { row, key: recoveryKey(routineId, randomUUID()), editor },
  )
  await mount(page)
  await page.waitForFunction(() => window.index?.unavailable)
  assert.deepEqual(
    (await snapshot(page)).map(({ kind }) => kind),
    ['entry'],
  )
  await page.evaluate(() => {
    IDBFactory.prototype.open = window.restoreIDB
    window.index.refresh()
  })
  await page.waitForFunction(() => !window.index.unavailable && window.index.drafts.length === 2)
  assert.deepEqual(
    (await snapshot(page)).map(({ kind }) => kind),
    ['tools', 'entry'],
  )
})
