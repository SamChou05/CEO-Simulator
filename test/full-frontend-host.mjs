// Exercise the real TSX compiler, QuickJS renderer, browser and SQLite store.
// Source is entered in the editor. No network interception or provider needed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const api = {
  id: 'count',
  description: 'Count sessions',
  inputs: [],
  files: [],
  resources: ['store'],
  source: 'function handle({store}) {const n=(store.n||0)+1;return {data:{n},store:{n}}}',
  tests: [
    { input: '{}', expect: '{"n":1}' },
    { input: '{}', expect: '{"n":2}' },
  ],
}
const source = `function Workspace({call,result}){
 const [name,edit]=React.useState<string>('')
 const [help,show]=React.useReducer(flag=>!flag,false)
 if(help)return <section><h1>Help</h1><button onClick={show}>Back</button></section>
 return <main><button onClick={show}>Help</button><label>Title<input value={name} onChange={e=>edit(e.target.value)}/></label>
 <h1>{name||'Writing'}</h1><button onClick={()=>call('count')}>Log</button>
 <p>{result?.ok?'Total '+result.data.n:result?.error}</p></main>
}`
async function setup(t) {
  const relay = relayServer('tsx', { built: !process.argv.includes('--dev') })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1280, height: 810 } })
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const click = (name, root) => button(name, root).click()
  const errors = [],
    calls = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (r.url() === url + '/api/component-api') calls.push(r.postDataJSON())
    if (r.url() === url + '/api/workspace-design') errors.push('Unrequested AI generation')
  })
  page.setDefaultTimeout(15000)
  await page.goto(url)
  await button('Switch workspace').waitFor()
  const canvas = page.locator('.front-canvas')
  async function preview(code) {
    await page.getByLabel('Workspace.tsx').fill(code)
    await click('Preview TSX')
    await click('View preview')
  }
  return { relay, page, canvas, click, button, errors, calls, preview }
}
test('full desk supports fast edits, approved storage, restart, isolation and version recovery', async (t) => {
  const { relay, page, canvas, click, button, errors, calls, preview } = await setup(t)
  await click('Switch workspace')
  await click('Operations')
  await click('Build with Codex')
  await click('Full workspace')
  await click('Frontend code')
  await page.getByLabel('API definitions').fill(JSON.stringify([api]))
  await preview(source)
  await click('Help', canvas)
  await click('Back', canvas)
  const title = 'A fast typing test'
  const field = canvas.getByLabel('Title')
  await field.pressSequentially(title)
  await canvas.getByRole('heading', { name: title }).waitFor()
  assert.equal(await field.inputValue(), title)
  await click('Log', canvas)
  await canvas.getByText('Keep the frontend to use its APIs.').waitFor()
  assert.equal(calls.length, 0)
  await click('Keep frontend')
  const dialog = page.getByRole('dialog', { name: 'Allow component action?' })
  await click('Log', canvas)
  await click('Deny', dialog)
  await canvas.getByText('Permission denied.').waitFor()
  assert.equal(calls.length, 0)
  async function log(n) {
    await click('Log', canvas)
    await click('Allow once', dialog)
    await canvas.getByText('Total ' + n, { exact: true }).waitFor()
    assert.equal(calls.length, n)
    assert.equal(calls.at(-1).space, 'operations')
  }
  await log(1)
  await relay.restart(page)
  await log(2)
  await click('Content', page.locator('.desk-side'))
  await button('New post').waitFor()
  assert.equal(await canvas.count(), 0)
  await click('Operations', page.locator('.desk-side'))
  await click('Edit frontend')
  await click('Frontend code')
  await preview('function Workspace(){return <h1>Revised</h1>}')
  await canvas.getByText('Revised').waitFor()
  await click('Keep frontend')
  await click('Edit frontend')
  await page.getByText('Frontend history (1)').click()
  await click('Preview version')
  await click('View preview')
  await canvas.getByText('Writing').waitFor()
  await click('Keep frontend')
  await log(3)
  await click('Use built-in view')
  await canvas.waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
})
test('Coding /ui full rejects unsupported output and loops, then installs and recovers', async (t) => {
  const { page, canvas, click, errors, calls, preview } = await setup(t)
  await page.keyboard.press('ControlOrMeta+k')
  const search = page.getByRole('combobox', { name: 'Search workspace' })
  await search.fill('/ui full An accessible editor')
  await search.press('Enter')
  const input = page.getByRole('textbox', { name: 'Describe your workspace' })
  await input.waitFor()
  assert.equal(await input.inputValue(), 'An accessible editor')
  await click('Frontend code')
  for (const [code, message] of [
    ['return <div style={{background:"url(https://example.invalid)"}}/>', 'Unsupported style'],
    ['return <iframe/>', 'supported native HTML'],
    ['while(true){}', 'limits'],
  ]) {
    await page.getByLabel('Workspace.tsx').fill('function Workspace(){' + code + '}')
    await click('Preview TSX')
    await page.locator('.front-editor [role=alert]').filter({ hasText: message }).waitFor()
  }
  await preview('function Workspace(){return <h1>My workbench</h1>}')
  await canvas.getByText('My workbench').waitFor()
  await click('Keep frontend')
  await page.reload()
  await canvas.getByText('My workbench').waitFor()
  await click('Use built-in view')
  await canvas.waitFor({ state: 'detached' })
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})
