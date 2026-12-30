// Offline production browser, real TSX compiler, QuickJS handler and SQLite store.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

test('full interface transfers require preview and fresh consent, leave data behind and survive restart', async (t) => {
  const relay = relayServer('frontend-transfers', { built: true })
  const browser = await chromium.launch()
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  const errors = [],
    calls = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (req) => {
    if (req.url() === url + '/api/component-api') calls.push(req.postDataJSON().space)
  })
  const surface = page.getByRole('region', { name: 'Workspace frontend' })
  const tools = page.getByRole('dialog', { name: 'Workspace tools' })
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const click = (name, root) => button(name, root).click()
  const open = async () => {
    await click('Workspace tools')
    await click('Full workspace', tools)
  }
  const upload = async (doc) =>
    tools.getByLabel('Frontend template file').setInputFiles({
      name: 'workspace.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(doc)),
    })
  const source = `function Workspace({call,result}){
    return <section><button onClick={()=>call("increment",{})}>Increment</button>
    <p>{result?.ok ? "Count " + result.data.count : result?.error || "Ready"}</p></section>
  }`
  const api = {
    id: 'increment',
    description: 'Save the counter',
    resources: ['store'],
    inputs: [],
    files: [],
    source: 'function handle({store}) {const count=(store.count||0)+1;return {data:{count},store:{count}}}',
    tests: [{ input: '{}', expect: '{"count":1}' }],
  }
  await page.goto(url)
  await click('Switch workspace')
  await click('Content')
  await click('Build with Codex')
  await click('Full workspace')
  await click('Frontend code')
  await page.getByLabel('Workspace.tsx').fill(source)
  await page.getByLabel('API definitions').fill(JSON.stringify([api]))
  await click('Preview TSX')
  await click('Keep frontend', surface)
  async function increment(count) {
    await click('Increment', surface)
    await click('Allow once')
    await surface.getByText('Count ' + count, { exact: true }).waitFor()
  }
  await increment(1)
  await open()
  const download = page.waitForEvent('download')
  await click('Export frontend', tools)
  const file = JSON.parse(await readFile(await (await download).path(), 'utf8'))
  assert.deepEqual(file, {
    format: 'relay-frontend-template',
    version: 1,
    app: { name: 'Custom workspace', summary: 'Edited locally', source, apis: [api] },
  })
  await page.keyboard.press('Escape')
  await click('Today')
  await open()
  for (const doc of [
    { ...file, grants: ['store'] },
    { ...file, version: 2 },
    { ...file, app: { ...file.app, apis: [{ ...api, resources: ['records'] }] } },
  ]) {
    await upload(doc)
    await tools.getByRole('alert').waitFor()
    assert.equal(await button('Preview frontend', tools).count(), 0)
  }
  await upload(file)
  await click('Preview frontend', tools)
  await click('Increment', surface)
  await surface
    .getByText(/Keep the frontend/)
    .first()
    .waitFor()
  await click('Discard preview', surface)
  assert.deepEqual(calls, ['content'])
  await open()
  await upload(file)
  await click('Preview frontend', tools)
  await click('Keep frontend', surface)
  await click('Increment', surface)
  await click('Deny')
  await surface
    .getByText(/Permission denied/)
    .first()
    .waitFor()
  assert.deepEqual(calls, ['content'])
  await increment(1)
  await relay.restart(page)
  await increment(2)
  await click('Content')
  await increment(2)
  assert.deepEqual(calls, ['content', 'today', 'today', 'content'])
  assert.deepEqual(errors, [])
})

test('desktop and narrow screen backups use the production dry run before copying', async (t) => {
  const relay = relayServer('backup-production', { built: true })
  const browser = await chromium.launch()
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const records = () => fetch(url + '/api/desks').then((r) => r.json())
  await page.goto(url)
  await click('Switch workspace')
  await click('Workspace tools')
  await button('Choose template file').waitFor()
  assert.equal(await button('Data backups').count(), 0)
  await page.keyboard.press('Escape')
  await click('Operations')
  await click('New task')
  await page
    .getByRole('textbox', { name: 'Title', exact: true })
    .fill('Review the revised publication schedule')
  await click('Save task')
  await button('Mark Review the revised publication schedule done').waitFor()
  await click('Workspace tools')
  await click('Data backups')
  const download = page.waitForEvent('download')
  await click('Download JSON backup')
  const path = await (await download).path()
  const original = await records()
  assert.equal(original.operations.length, 1)
  await page.setViewportSize({ width: 320, height: 660 })
  const tools = page.getByRole('dialog', { name: 'Workspace tools' })
  await tools.getByLabel('Backup file').setInputFiles(path)
  await click('Run dry run')
  await button('Import 1 copy').waitFor()
  assert.deepEqual(await records(), original)
  assert.ok(await tools.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await click('Import 1 copy')
  await tools.getByText('Import complete. Confirmed 1 copy.').waitFor()
  await click('Run dry run')
  await tools.getByText('0 new · 1 already copied · 0 conflicts').waitFor()
  assert.equal(await button('Import 1 copy').count(), 0)
  await page.keyboard.press('Escape')
  await relay.restart(page)
  const result = await records()
  assert.equal(result.operations.length, 2)
  assert.equal(new Set(result.operations.map((x) => x.id)).size, 2)
  assert.equal(result.operations[0].title, original.operations[0].title)
})
