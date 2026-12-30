// Offline generation fixtures with the real isolated renderer, approval flow and SQLite store.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const store = {
  id: 'count',
  description: 'Save the counter',
  resources: ['store'],
  inputs: [],
  files: [],
  source: 'function handle({store}) { const count=(store.count||0)+1; return {data:{count},store:{count}} }',
  tests: [{ input: '{}', expect: '{"count":1}' }],
}
const frontend = (name, summary) => ({
  name,
  summary,
  source: `function Workspace({call,result}) { return <section><h1>${name}</h1>
    <button onClick={()=>call('count',{})}>Increment</button>
    <p>{result?.ok?'Count '+result.data.count:'Ready'}</p></section> }`,
  apis: [store],
})

test('full frontend follow-ups keep workspace context and protect records and drafts through replacements', async (t) => {
  const relay = relayServer('frontend-conversation')
  const browser = await chromium.launch()
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  const context = await browser.newContext({ viewport: { width: 1280, height: 810 } })
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const editor = page.getByRole('region', { name: 'Build a full workspace' })
  const conversation = editor.getByRole('region', { name: 'Workspace conversation' })
  const surface = page.getByRole('region', { name: 'Workspace frontend' })
  const tools = page.getByRole('dialog', { name: 'Workspace tools' })
  const input = editor.getByRole('textbox', { name: 'Describe your workspace' })
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const click = (name, root) => button(name, root).click()
  const keep = button('Keep frontend', surface)
  const consent = surface.getByRole('checkbox', { name: 'I accept these storage changes' })
  const initial = frontend('Counter', 'Built a counter with saved totals.')
  const refined = frontend('Daily counter', 'Renamed the counter and kept saved totals.')
  const removed = {
    name: 'Read only',
    summary: 'Replaced the counter with a dashboard.',
    source: 'function Workspace() { return <h1>Read only</h1> }',
    apis: [],
  }
  const replies = new Map([
    ['Build a counter with persistence', initial],
    ['Rename it to Daily counter', refined],
    ['Replace the counter with a dashboard', removed],
  ])
  const requests = []
  const pending = Promise.withResolvers()
  const release = Promise.withResolvers()
  await page.route(url + '/api/workspace-design', async (route) => {
    const request = route.request().postDataJSON()
    requests.push(request)
    const next = replies.get(request.request.split(' Original request: ').at(-1))
    if (request.request === 'Keep these unsent words') {
      pending.resolve()
      await release.promise
    }
    await route.fulfill({ json: { design: next ?? initial } })
  })

  await page.goto(url)
  await click('Switch workspace')
  await click('Operations')
  await click('Build with Codex')
  await click('Full workspace')
  await input.fill('Build a counter with persistence')
  await click('Build frontend', editor)
  await conversation
    .getByText(initial.summary, { exact: false })
    .waitFor()
    .catch(async (error) => {
      throw new Error(await editor.innerText(), { cause: error })
    })
  await input.fill('Rename it to Daily counter')
  await click('Build frontend', editor)
  await conversation.getByText(refined.summary, { exact: false }).waitFor()
  await conversation.getByText('Earlier requests (1)').click()
  await conversation.getByText('Build a counter with persistence', { exact: false }).waitFor()
  assert.deepEqual(requests[1].previous, initial)
  assert.equal(requests[1].request, 'Rename it to Daily counter')
  assert.equal(await input.inputValue(), '')
  await click('View preview', editor)
  await surface.getByRole('heading', { name: refined.name }).waitFor()
  await keep.click()

  async function increment(count) {
    await click('Increment', surface)
    await click('Allow once', page.getByRole('dialog', { name: 'Allow component action?' }))
    await surface.getByText('Count ' + count, { exact: true }).waitFor()
  }
  await increment(1)
  await relay.restart(page)
  await click('Edit frontend', surface)
  await conversation.getByText(refined.summary, { exact: false }).waitFor()
  await input.fill('Replace the counter with a dashboard')
  await click('Build frontend', editor)
  await conversation.getByText(removed.summary, { exact: false }).waitFor()
  assert.deepEqual(requests[2].previous, refined)
  assert.equal('store' in requests[2], false)
  await input.fill('Keep these unsent words')
  await click('View preview', editor)
  const warning = surface.getByRole('alert').filter({ hasText: 'This preview disconnects count' })
  await warning.waitFor()
  await surface.getByRole('heading', { name: removed.name }).waitFor()
  assert.ok(await keep.isDisabled())
  await consent.check()
  await click('Discard preview', surface)
  await click('Edit frontend', surface)
  assert.equal(await input.inputValue(), 'Keep these unsent words')
  await conversation.getByText(refined.summary, { exact: false }).waitFor()
  assert.equal(await conversation.getByText(removed.summary, { exact: false }).count(), 0)

  const tab = await context.newPage()
  await tab.goto(url)
  await click('Build frontend', editor)
  await pending.promise
  await tab.evaluate(() => {
    const key = 'relay:frontend:1:operations'
    const saved = JSON.parse(localStorage.getItem(key))
    saved.versions[0].stamp += 1
    localStorage.setItem(key, JSON.stringify(saved))
  })
  release.resolve()
  await editor.getByRole('alert').filter({ hasText: 'This workspace changed' }).waitFor()
  assert.equal(await input.inputValue(), 'Keep these unsent words')
  assert.equal(await button('View preview', editor).count(), 0)
  await tab.close()

  await click('Close builder')
  await click('Workspace tools')
  await click('Full workspace', tools)
  await tools.getByLabel('Frontend template file').setInputFiles({
    name: 'workspace.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'relay-frontend-template', version: 1, app: removed })),
  })
  await click('Preview frontend', tools)
  await warning.waitFor()
  assert.ok(await keep.isDisabled())
  assert.equal(await consent.isChecked(), false)
  await consent.check()
  await keep.click()
  await surface.getByRole('heading', { name: removed.name }).waitFor()
  await click('Edit frontend', surface)
  await editor.getByText('Frontend history (1)').click()
  await click('Preview version', editor)
  await click('View preview', editor)
  await surface.getByRole('heading', { name: refined.name }).waitFor()
  await keep.click()
  await increment(2)
  await click('Content', page.locator('.desk-side'))
  await click('Build with Codex')
  await click('Full workspace')
  await input.waitFor()
  assert.equal(await input.inputValue(), '')
  assert.equal(await conversation.count(), 0)
  assert.deepEqual(errors, [])
})
