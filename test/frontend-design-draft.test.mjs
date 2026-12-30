// Offline Chromium with scripted generation and the real preview compiler and API checks.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const source = (name) => `function Workspace() { return <h1>${name}</h1> }`
const counter = {
  id: 'count',
  description: 'Save the count',
  resources: ['store'],
  files: [],
  inputs: [],
  source: 'function handle({store}) {const count=(store.count||0)+1; return {data:{count},store:{count}}}',
  tests: [{ input: '{}', expect: '{"count":1}' }],
}
const generated = {
  name: 'Reading list',
  summary: 'Created a reading list.',
  source: source('Reading list'),
  apis: [counter],
}

async function setup(t, hash = '') {
  const relay = relayServer('frontend-design-draft')
  const browser = await chromium.launch()
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } })
  context.setDefaultTimeout(12000)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(url + hash)
  return { url, context, page, errors }
}

function controls(page) {
  const editor = page.getByRole('region', { name: 'Build a full workspace' })
  const recovery = editor.getByRole('region', { name: 'Unfinished design' })
  const surface = page.getByRole('region', { name: 'Workspace frontend' })
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const click = (name, root) => button(name, root).click()
  const field = (name, root = editor) => root.getByRole('textbox', { name, exact: true })
  const heading = (name) => surface.getByRole('heading', { name, exact: true })
  return { editor, recovery, surface, button, click, field, heading }
}

test('personal design recovery waits for consent and retains exact code, definitions and the prompt', async (t) => {
  const { page, errors } = await setup(t, '/#personal')
  const { editor, recovery, surface, button, click, field, heading } = controls(page)
  let requests = 0
  let checks = 0
  let liveCalls = 0
  await page.route('**/api/workspace-design', (route) => {
    requests++
    return route.fulfill({ json: { design: generated } })
  })
  page.on('request', (request) => {
    if (request.url().endsWith('/api/component-api/test')) checks++
    if (request.url().endsWith('/api/component-api')) liveCalls++
  })

  await click('Custom app')
  await field('App name', page).fill('Library')
  await field('Describe your app', page).fill('Build a reading list')
  await click('Continue to designer')
  await click('Build preview', editor)
  await button('View preview', editor).waitFor()
  await field('Describe your workspace').fill('Unsent follow-up')
  assert.equal(checks, 1)

  async function openRecovery() {
    await page.reload()
    assert.equal(await surface.count(), 0, 'Reload leaves the preview inactive')
    const full = button('Full workspace')
    await full.waitFor()
    await full.click()
    await recovery.waitFor()
    assert.equal(await field('Describe your workspace').inputValue(), 'Unsent follow-up')
    assert.equal(requests, 1)
  }

  await openRecovery()
  assert.equal(checks, 1)
  await click('Resume design draft', recovery)
  await heading('Reading list').waitFor()
  assert.equal(checks, 2, 'Explicit resume rechecks the renderer and API tests')
  await click('Edit code', editor)
  const unfinishedSource = 'function Workspace() {\n  return <main'
  const unfinishedDefinitions = '[ // finish this later'
  await field('Workspace.tsx').fill(unfinishedSource)
  await field('API definitions').fill(unfinishedDefinitions)
  await openRecovery()
  await click('Resume design draft', recovery)
  assert.equal(await field('Workspace.tsx').inputValue(), unfinishedSource)
  assert.equal(await field('API definitions').inputValue(), unfinishedDefinitions)
  await heading('Reading list').waitFor()
  await click('Preview TSX', editor)
  await editor.getByRole('alert').filter({ hasText: 'Enter a JSON array of API definitions' }).waitFor()

  const revised = source('Books to read') + '\n\n'
  const definitions = JSON.stringify([counter], null, 4) + '\n'
  await field('Workspace.tsx').fill(revised)
  await field('API definitions').fill(definitions)
  await click('Preview TSX', editor)
  await heading('Books to read').waitFor()
  await openRecovery()
  await page.route(
    '**/api/component-api/test',
    (route) => route.fulfill({ status: 422, json: { error: 'API checks need an update.' } }),
    { times: 1 },
  )
  await click('Resume design draft', recovery)
  await editor.getByRole('alert').filter({ hasText: 'API checks need an update.' }).waitFor()
  assert.equal(await surface.count(), 0)
  assert.equal(await field('Workspace.tsx').inputValue(), revised)
  assert.equal(await field('API definitions').inputValue(), definitions)
  await click('Preview TSX', editor)
  await heading('Books to read').waitFor()
  await click('View preview', editor)
  await page.evaluate(() => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key.startsWith('relay:frontend:1:'))
        throw new DOMException('Browser storage is full.', 'QuotaExceededError')
      return set.call(this, key, value)
    }
  })
  await click('Use this app', surface)
  await surface.getByRole('alert').filter({ hasText: 'Could not save to browser storage' }).waitFor()
  assert.ok(await button('Use this app', surface).isEnabled())
  await heading('Books to read').waitFor()
  await openRecovery()
  await click('Resume design draft', recovery)
  await click('View preview', editor)
  await click('Use this app', surface)
  await page.reload()
  await heading('Books to read').waitFor()
  await click('Edit app', surface)
  assert.equal(await recovery.count(), 0)
  assert.equal(await field('Describe your workspace').inputValue(), 'Unsent follow-up')
  assert.equal(requests, 1)
  assert.equal(liveCalls, 0)
  assert.deepEqual(errors, [])
})

test('a stale workspace design opens as editable code alongside the frontend installed in another tab', async (t) => {
  const { url, context, page, errors } = await setup(t)
  const { editor, recovery, surface, button, click, field, heading } = controls(page)
  await click('Switch workspace')
  await click('Operations')
  await click('Build with Codex')
  await click('Full workspace')
  await click('Frontend code', editor)
  await field('Workspace.tsx').fill(source('First version'))
  await click('Preview TSX', editor)
  await click('View preview', editor)
  await click('Keep frontend', surface)
  await click('Edit frontend', surface)
  await click('Frontend code', editor)
  await field('Workspace.tsx').fill(source('My unfinished version'))
  await click('Preview TSX', editor)
  await heading('My unfinished version').waitFor()
  await field('Describe your workspace').fill('Keep this request in my tab')

  const other = await context.newPage()
  const tab = controls(other)
  await other.goto(url)
  await tab.heading('First version').waitFor()
  await tab.click('Edit frontend', tab.surface)
  assert.equal(await tab.recovery.count(), 0)
  await tab.click('Frontend code', tab.editor)
  await tab.field('Workspace.tsx').fill(source('New installed version'))
  await tab.click('Preview TSX', tab.editor)
  await tab.click('View preview', tab.editor)
  await tab.click('Keep frontend', tab.surface)
  await surface.getByText('This workspace changed in another window. Discard the preview.').waitFor()
  assert.ok(await button('Keep frontend', surface).isDisabled())

  await page.reload()
  await heading('New installed version').waitFor()
  await click('Edit frontend', surface)
  await recovery.getByRole('alert').filter({ hasText: 'installed frontend changed' }).waitFor()
  await click('Resume design draft', recovery)
  assert.equal(await field('Workspace.tsx').inputValue(), source('My unfinished version'))
  await heading('New installed version').waitFor()
  assert.equal(await button('Keep frontend', surface).count(), 0)
  assert.equal(await field('Describe your workspace').inputValue(), 'Keep this request in my tab')

  await page.reload()
  await click('Edit frontend', surface)
  await click('Discard design draft', recovery)
  await heading('New installed version').waitFor()
  assert.equal(await field('Describe your workspace').inputValue(), 'Keep this request in my tab')
  await page.reload()
  await click('Edit frontend', surface)
  assert.equal(await recovery.count(), 0)
  assert.deepEqual(errors, [])
})
