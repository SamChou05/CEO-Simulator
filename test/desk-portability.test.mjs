import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { inspectDeskCopies } from '../server/desk-portability.mjs'
import { readDesks, writeDesk } from '../server/desk-store.mjs'
import { Store } from '../server/store.mjs'

function createAction(space, fields = {}) {
  return {
    space,
    requestId: randomUUID(),
    item: {
      id: randomUUID(),
      revision: 0,
      title: 'Workspace record',
      body: '',
      stage: space === 'content' ? 'draft' : 'todo',
      date: '',
      label: '',
      archived: false,
      ...fields,
    },
  }
}

function copyProbe({ space, requestId, item: { id, revision, title, body, stage, date, label, archived } }) {
  const digest = createHash('sha256')
    .update(JSON.stringify([space, id, revision, { title, body, stage, date, label, archived }]))
    .digest('hex')
  return { id, requestId, digest }
}

test('dry-run status uses the exact receipt and scopes destination IDs without changing SQLite rows', (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const { db } = store
  const first = createAction('content')
  const fresh = createAction('content')
  const conflict = createAction('content')
  writeDesk(db, first)
  writeDesk(db, createAction('content', { id: conflict.item.id }))
  writeDesk(db, createAction('operations', { id: fresh.item.id }))
  writeDesk(db, createAction('content', { id: first.item.id, revision: 1, title: 'Edited after copying' }))
  const before = readDesks(db)
  const probe = copyProbe(first)
  assert.deepEqual(
    inspectDeskCopies(db, {
      space: 'content',
      copies: [copyProbe(fresh), probe, copyProbe(conflict), { ...probe, digest: '0'.repeat(64) }],
    }),
    { result: ['new', 'copied', 'conflict', 'conflict'] },
  )
  assert.deepEqual(inspectDeskCopies(db, { space: 'operations', copies: [probe] }), { result: ['conflict'] })
  for (const body of [
    { space: 'today', copies: [] },
    { space: 'content', copies: [{ ...probe, item: first.item }] },
    { space: 'content', copies: [{ ...probe, digest: 'bad' }] },
    { space: 'operations', copies: Array(129).fill(probe) },
  ])
    assert.throws(() => inspectDeskCopies(db, body), { status: 400 })
  assert.deepEqual(readDesks(db), before)
})

// Mount only the delegated component. A loopback HTTP fixture calls the real
// store and dry-run handler against temporary SQLite files. No shared dist.
async function launch(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium')
    return
  }
  const dir = await mkdtemp(join(tmpdir(), 'relay-portability-'))
  let store = new Store(join(dir, 'source.sqlite'))
  let loseResponse = false
  const checks = []
  const writes = []
  const errors = []
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import {createRoot} from 'react-dom/client'
        import './src/style.css'
        import './src/desks/desks.css'
        import WorkspaceDataTools from './src/desks/portability/WorkspaceDataTools'
        const root = createRoot(document.getElementById('root'))
        root.render(<WorkspaceDataTools space={location.pathname === '/operations' ? 'operations' : 'content'} />)
      `,
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    },
    jsx: 'automatic',
    write: false,
    bundle: true,
    outdir: 'memory',
  })
  function json(res, status, value) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(value))
  }
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname
    if (path === '/content' || path === '/operations') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end(
        '<!doctype html><link rel="stylesheet" href="/stdin.css"><div id="root"></div><script src="/stdin.js"></script>',
      )
    }
    const asset = outputFiles.find((file) => file.path.endsWith(path))
    if (asset) {
      res.writeHead(200, { 'Content-Type': path.endsWith('.js') ? 'text/javascript' : 'text/css' })
      return res.end(asset.contents)
    }
    if (path !== '/api/desks' && path !== '/api/desks/portability') return json(res, 404, {})
    if (req.method === 'GET' && path === '/api/desks') return json(res, 200, readDesks(store.db))
    if (req.method !== 'POST' || req.headers.origin !== 'http://' + req.headers.host)
      return json(res, 403, { error: 'Expected same-origin POST' })
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks))
      if (path === '/api/desks/portability') {
        checks.push(body)
        return json(res, 200, inspectDeskCopies(store.db, body))
      }
      writes.push(body)
      const result = writeDesk(store.db, body)
      if (loseResponse) {
        loseResponse = false
        return json(res, 503, { error: 'Save acknowledgement unavailable' })
      }
      return json(res, 200, { result })
    } catch (error) {
      return json(res, error.status || 500, { error: error.message })
    }
  })
  t.after(async () => {
    await browser.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    store.close()
    await rm(dir, { recursive: true, force: true })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  const context = await browser.newContext({ viewport: { width: 420, height: 850 } })
  context.setDefaultTimeout(5000)
  context.on('weberror', (error) => errors.push(error.error().message))
  return {
    url,
    dir,
    checks,
    writes,
    errors,
    read: () => readDesks(store.db),
    write: (action) => writeDesk(store.db, action),
    reopen(file) {
      store.close()
      store = new Store(join(dir, file + '.sqlite'))
    },
    interruptAfterCommit() {
      loseResponse = true
    },
    async page(space) {
      const page = await context.newPage()
      await page.goto(url + '/' + space)
      return page
    },
  }
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
const input = (page) => page.getByLabel('Backup file', { exact: true })
function textUpload(page, backup) {
  const buffer = Buffer.isBuffer(backup)
    ? backup
    : Buffer.from(typeof backup === 'string' ? backup : JSON.stringify(backup))
  return input(page).setInputFiles({ name: 'relay-backup.json', mimeType: 'application/json', buffer })
}

async function download(page, destination) {
  const result = page.waitForEvent('download')
  await button(page, 'Download JSON backup').click()
  const file = await result
  assert.match(file.suggestedFilename(), /^relay-(content|operations)-\d{4}-\d{2}-\d{2}\.json$/)
  await file.saveAs(destination)
  return JSON.parse(await readFile(destination, 'utf8'))
}

async function runDry(page, counts) {
  await button(page, 'Run dry run').click()
  await page.getByText(counts, { exact: true }).waitFor()
}

function savedFields({ id, revision, updatedAt, ...fields }) {
  return fields
}

test('Chromium restores same-kind backups across SQLite files, resumes after lost acknowledgement and deduplicates concurrent approvals', async (t) => {
  const relay = await launch(t)
  if (!relay) return
  const archive = relay.write(
    createAction('content', {
      title: 'Retired plan',
      stage: 'published',
      archived: true,
      date: '2028-02-29',
      label: 'Newsletter',
      body: '\tArchive copy\r\nSecond line 🌒\n',
    }),
  )
  const markup = '<img src=x onerror="window.ran=true">\n{"title": "text"}'
  const article = relay.write(
    createAction('content', { title: 'March draft', stage: 'review', body: markup }),
  )
  const task = relay.write(
    createAction('operations', {
      title: 'Review dependencies',
      stage: 'blocked',
      body: 'Check prerequisites',
      label: 'Taylor',
      date: '2027-02-20',
    }),
  )
  const contentPage = await relay.page('content')
  const opsPage = await relay.page('operations')
  const contentPath = join(relay.dir, 'content.json')
  const opsPath = join(relay.dir, 'operations.json')
  const content = await download(contentPage, contentPath)
  const operations = await download(opsPage, opsPath)
  assert.deepEqual(content, {
    format: 'relay-workspace-data',
    version: 1,
    space: 'content',
    records: [article, archive],
  })
  assert.deepEqual(operations, { ...content, space: 'operations', records: [task] })

  relay.reopen('destination')
  const existing = relay.write(
    createAction('content', { id: article.id, title: 'Different destination draft' }),
  )
  await input(opsPage).setInputFiles(contentPath)
  await opsPage.getByRole('alert').getByText('Open Content to import this backup.').waitFor()
  await input(contentPage).setInputFiles(contentPath)
  await contentPage.getByText('2 records · 1 archived', { exact: true }).waitFor()
  await contentPage.getByText('March draft', { exact: true }).click()
  assert.equal(await contentPage.locator('details[open] pre').textContent(), markup)
  assert.equal(await contentPage.evaluate(() => window.ran), undefined)
  assert.equal(await contentPage.locator('img').count(), 0)
  assert.equal(await button(contentPage, 'Import 2 copies').count(), 0)
  const before = relay.read()
  await runDry(contentPage, '2 new · 0 already copied · 0 conflicts')
  assert.deepEqual(relay.read(), before)
  assert.equal(relay.writes.length, 0)
  assert.deepEqual(Object.keys(relay.checks[0].copies[0]).sort(), ['digest', 'id', 'requestId'])
  relay.interruptAfterCommit()
  await button(contentPage, 'Import 2 copies').click()
  await contentPage
    .getByRole('alert')
    .getByText(/Import stopped at record 2 after confirming 0 of 2 copies/)
    .waitFor()
  const [first] = relay.read().content
  assert.notEqual(first.id, archive.id)
  assert.deepEqual(savedFields(first), savedFields(archive))
  assert.equal(first.revision, 1)
  assert.equal(relay.read().content.length, 2)

  relay.reopen('destination')
  const { updatedAt, ...editable } = first
  const edited = relay.write(createAction('content', { ...editable, body: 'Keep this destination edit' }))
  await contentPage.reload()
  await input(contentPage).setInputFiles(contentPath)
  await runDry(contentPage, '1 new · 1 already copied · 0 conflicts')
  await button(contentPage, 'Import 1 copy').click()
  await contentPage.getByRole('status').getByText('Import complete. Confirmed 1 copy.').waitFor()
  const [copy, editedNow, existingNow] = relay.read().content
  assert.notEqual(copy.id, article.id)
  assert.deepEqual(savedFields(copy), savedFields(article))
  assert.deepEqual(editedNow, edited)
  assert.deepEqual(existingNow, existing)
  assert.equal(relay.writes.length, 2)

  // Reordering fields, rows and source-only metadata preserves copy identity.
  const reformatted = {
    ...content,
    records: [archive, article].map((record) => ({
      ...Object.fromEntries(Object.entries(record).reverse()),
      revision: record.revision + 1,
      updatedAt: record.updatedAt + 1,
    })),
  }
  await textUpload(contentPage, reformatted)
  await runDry(contentPage, '0 new · 2 already copied · 0 conflicts')
  assert.equal(relay.writes.length, 2)

  const otherTab = await relay.page('operations')
  for (const page of [opsPage, otherTab]) {
    await input(page).setInputFiles(opsPath)
    await runDry(page, '1 new · 0 already copied · 0 conflicts')
  }
  await Promise.all([opsPage, otherTab].map((page) => button(page, 'Import 1 copy').click()))
  await Promise.all(
    [opsPage, otherTab].map((page) =>
      page.getByRole('status').getByText('Import complete. Confirmed 1 copy.').waitFor(),
    ),
  )
  assert.deepEqual(relay.writes[2], relay.writes[3])
  assert.equal(relay.read().operations.length, 1)
  assert.deepEqual(savedFields(relay.read().operations[0]), savedFields(task))
  assert.deepEqual(relay.errors, [])
})

test('Chromium blocks unsafe and malformed backups before writes and reports exact collision and pagination results', async (t) => {
  const relay = await launch(t)
  if (!relay) return
  const page = await relay.page('content')
  const record = relay.write(createAction('content', { title: 'Approved material' }))
  const backup = { format: 'relay-workspace-data', version: 1, space: 'content', records: [record] }
  const json = JSON.stringify(backup)
  const withRow = (fields) => ({ ...backup, records: [{ ...record, ...fields }] })
  const before = relay.read()
  for (const [value, error] of [
    [Buffer.from([0xff]), /UTF-8/],
    [{ ...backup, version: 2 }, /version is unsupported/],
    [{ ...backup, design: { source: 'run()' } }, /unexpected fields/],
    [withRow({ settings: {} }), /Record 1 contains invalid/],
    [withRow({ stage: 'scheduled' }), /Record 1 contains invalid/],
    [withRow({ date: '2027-02-29' }), /Record 1 contains invalid/],
    [withRow({ body: '\ud800' }), /Record 1 contains invalid/],
    [{ ...backup, records: [record, record] }, /Record 2 repeats a source ID/],
    [json.replace('"title":', '"\\u0074itle":"other", "title":'), /repeats a JSON field name/],
    [
      {
        ...backup,
        records: [record, { ...record, id: randomUUID(), archived: true, body: 'password="fixture-only"' }],
      },
      /Potential credentials detected in 1 record, starting at record 2/,
    ],
  ]) {
    await textUpload(page, value)
    await page.getByRole('alert').getByText(error).waitFor()
    assert.equal(await button(page, 'Run dry run').count(), 0)
    assert.equal(await page.getByText(record.title, { exact: true }).count(), 0)
  }
  assert.deepEqual(relay.read(), before)
  assert.deepEqual(relay.checks, [])
  assert.deepEqual(relay.writes, [])

  const records = [
    record,
    ...Array.from({ length: 128 }, (_, i) => ({ ...record, id: randomUUID(), title: `Record ${i + 2}` })),
  ]
  await textUpload(page, { ...backup, records })
  await page.getByText('Records 1–20 of 129', { exact: true }).waitFor()
  await button(page, 'Next').click()
  await page.getByText('Records 21–40 of 129', { exact: true }).waitFor()
  await button(page, 'Previous').click()
  await runDry(page, '129 new · 0 already copied · 0 conflicts')
  assert.deepEqual(
    relay.checks.map((check) => check.copies.length),
    [128, 1],
  )
  const collision = relay.write(
    createAction('content', { id: relay.checks[0].copies[0].id, title: 'Existing unrelated draft' }),
  )
  await runDry(page, '128 new · 0 already copied · 1 conflicts')
  await page.getByText('Drafting · Copy conflict', { exact: true }).waitFor()
  assert.equal(await button(page, 'Import 128 copies').count(), 0)
  assert.deepEqual(relay.read().content, [collision, record])
  assert.deepEqual(relay.writes, [])
  assert.deepEqual(relay.errors, [])
})
