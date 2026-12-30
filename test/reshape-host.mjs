// Scripted provider replies. Real production browser, HTTP routes, SQLite, TSX and QuickJS.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const plan = {
  routine: {
    name: 'Friday notes',
    instructions: 'Write a short project summary.',
    fields: ['Highlights', 'Customer', 'Budget'],
  },
  layout: 'stacked',
  accent: 'teal',
  sources: [1, 0, -1],
}
async function setup(t) {
  const relay = relayServer('reshape', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1300, height: 890 } })
  const page = await context.newPage()
  page.setDefaultTimeout(9000)
  const errors = [],
    calls = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (r.url() === url + '/api/component-api') calls.push(r.postDataJSON())
  })
  const click = (name) => page.getByRole('button', { name, exact: typeof name === 'string' }).click()
  const field = (name) => page.getByRole('textbox', { name, exact: true })
  await page.goto(url + '/#personal')
  return { relay, page, field, click, errors, calls }
}

test('refine a routine, preserve saved work and recover hidden fields across a restart', async (t) => {
  const { relay, page, field, click, errors } = await setup(t)
  const requests = []
  await page.route('**/api/desks/routine-assist', (route) => {
    requests.push(route.request().postDataJSON())
    return route.fulfill({ json: { result: requests.length === 1 ? plan : { ...plan, accent: 'rose' } } })
  })
  await click(/^Client update/)
  await click('Create workspace')
  await field('Client and project').fill('Original client')
  await field('Decisions needed').fill('Original decisions')
  await field('Entry title').fill('First report')
  await field('Output').fill('Original copy')
  await click('Save entry')
  await page.getByRole('button', { name: 'Open First report' }).waitFor()
  await click('Clear for next')
  await field('Client and project').fill('Unfinished client')
  await field('Progress this week').fill('Unfinished progress')
  await field('Decisions needed').fill('Unfinished decisions')
  await field('Output').fill('Unfinished copy')
  await click('Talk to Relay')
  const ask = field('Tell Relay what to change')
  await ask.fill('Change the fields')
  await click('Suggest changes')
  const source = page.getByLabel('Source for Highlights')
  assert.equal(await source.inputValue(), '1')
  await source.selectOption('0')
  assert.equal(await page.getByRole('button', { name: 'Apply changes' }).isDisabled(), true)
  await source.selectOption('1')
  await ask.fill('Make it rose')
  await click('Refine proposal')
  await page.locator('.change-review').getByText(/Rose/).waitFor()
  assert.deepEqual(requests[1].previous, plan)
  assert.doesNotMatch(JSON.stringify(requests), /Unfinished|Original|First report/)
  await page.setViewportSize({ width: 390, height: 810 })
  assert.ok(await page.locator('.routine-stage:visible').evaluate((s) => s.scrollWidth <= s.clientWidth + 1))
  await click('Apply changes')
  assert.equal(await field('Highlights').inputValue(), 'Unfinished progress')
  assert.equal(await field('Customer').inputValue(), 'Unfinished client')
  assert.equal(await field('Budget').inputValue(), '')
  await field('Budget').fill('Extra value')
  await page.setViewportSize({ width: 1300, height: 890 })
  await relay.restart(page)
  assert.equal(await field('Budget').inputValue(), 'Extra value')
  await click('Talk to Relay')
  await page.getByText(/Setup history/).click()
  await click('Review v1')
  await click('Restore setup')
  assert.equal(await field('Client and project').inputValue(), 'Unfinished client')
  assert.equal(await field('Decisions needed').inputValue(), 'Unfinished decisions')
  assert.equal(await field('Output').inputValue(), 'Unfinished copy')
  await page.getByText('Extra value', { exact: true }).waitFor()
  await click('Open First report')
  const dialog = page.getByRole('dialog')
  assert.equal(await dialog.getByLabel('Decisions needed').inputValue(), 'Original decisions')
  assert.equal(await dialog.getByRole('textbox', { name: 'Output' }).inputValue(), 'Original copy')
  await click('Close')
  assert.equal(await field('Output').inputValue(), 'Unfinished copy')
  assert.deepEqual(errors, [])
})

const summary = {
  id: 'titles',
  description: 'Show latest title',
  files: [],
  inputs: [],
  resources: ['routineEntries'],
  source: 'function handle({records}) {return {data:{first:records[0]||null}}}',
  tests: [{ input: '{}', expect: '{"first":null}' }],
}
const counter = {
  id: 'count',
  description: 'Add one',
  files: [],
  inputs: [],
  resources: ['store'],
  source: 'function handle({store}){const n=(store.n||0)+1;return {data:{n},store:{n}}}',
  tests: [{ input: '{}', expect: '{"n":1}' }],
}
test('full workspace preview, read-only summaries after consent, app data recovery and built-in fallback', async (t) => {
  const { relay, page, field, click, calls, errors } = await setup(t)
  const requests = []
  const design = {
    name: 'Report board',
    summary: 'Recent reports and a counter.',
    apis: [summary, counter],
    source: `function Workspace({call,result}){
  const [text,write]=React.useState('');return <main><label>Draft note<input value={text} onChange={e=>write(e.target.value)}/></label><button onClick={()=>call('titles')}>Load latest</button>
  <button onClick={()=>call('count')}>Add one</button>
  <p>{result?.ok?JSON.stringify(result.data):result?.error}</p></main>}`,
  }
  await page.route('**/api/workspace-design', (route) => {
    requests.push(route.request().postDataJSON())
    return route.fulfill({ json: { design } })
  })
  await click(/^Client update/)
  await click('Create workspace')
  await field('Progress this week').fill('Sensitive content')
  await field('Entry title').fill('First report')
  await field('Output').fill('Private output')
  await click('Save entry')
  await page.getByRole('button', { name: 'Open First report' }).waitFor()
  await click('Clear for next')
  await field('Output').fill('Unfinished draft')
  await click('Talk to Relay')
  await click('Full workspace')
  await field('Describe your workspace').fill('A board for recent reports with a counter')
  await click('Build preview')
  await click('View preview')
  await click('Load latest')
  assert.equal(calls.length, 0)
  assert.doesNotMatch(
    JSON.stringify(requests),
    /Sensitive content|First report|Private output|Unfinished draft/,
  )
  await click('Use this app')
  await click('Load latest')
  await page
    .getByRole('dialog')
    .getByText(/Read up to 100 saved entry titles/)
    .waitFor()
  await click('Deny')
  assert.equal(calls.length, 0)
  await click('Load latest')
  await click('Allow once')
  const canvas = page.locator('.front-canvas')
  const value = canvas.locator('p')
  await canvas.getByText(/First report/).waitFor()
  const first = JSON.parse(await value.innerText()).first
  assert.deepEqual(Object.keys(first).sort(), ['createdAt', 'revision', 'title'])
  assert.equal(first.title, 'First report')
  async function add(n) {
    await click('Add one')
    await click('Allow once')
    await canvas.getByText(JSON.stringify({ n }), { exact: true }).waitFor()
  }
  await add(1)
  await add(2)
  await click('Talk to Relay')
  await click('Recover app data')
  await click('Review data v1')
  const values = page.locator('.app-compare dd')
  await values.first().waitFor()
  assert.deepEqual(await values.allTextContents(), ['2', '1'])
  await click('Restore data v1')
  await page.getByText(/Restored count/).waitFor()
  await relay.restart(page)
  await add(2)
  const note = field('Draft note')
  await note.fill('Unsaved in the app')
  await click('Today')
  await page.getByLabel('Saved routines').getByRole('button', { name: 'Client update' }).click()
  assert.equal(await note.inputValue(), 'Unsaved in the app')
  await click('Edit app')
  await field('Describe your workspace').fill('Rearrange the board')
  await click('Update preview')
  await click('View preview')
  await page.getByText(/You edited the current app/).waitFor()
  assert.ok(await page.getByRole('button', { name: 'Use this app' }).isDisabled())
  await click('Discard preview')
  assert.equal(await note.inputValue(), 'Unsaved in the app')
  await click('Use built-in view')
  assert.equal(await field('Output').inputValue(), 'Unfinished draft')
  await page.getByRole('button', { name: 'Open First report' }).waitFor()
  assert.deepEqual(errors, [])
})

test('Today carries a custom app request to review without sending it', async (t) => {
  const { page, click, field, errors } = await setup(t)
  let sent = false
  page.on('request', (r) => {
    if (r.url().endsWith('/api/workspace-design')) sent = true
  })
  await click('Custom app')
  await field('App name').fill('Library')
  await field('Describe your app').fill('Build a reading list')
  await click('Continue to designer')
  assert.equal(await field('Describe your workspace').inputValue(), 'Build a reading list')
  assert.equal(sent, false)
  await click('Workspace tools')
  await click('App data')
  await page.getByText(/No saved app data/).waitFor()
  assert.deepEqual(errors, [])
})

test('a stale tab cannot overwrite a new setup and recovers its own draft on reload', async (t) => {
  const { page, click, field } = await setup(t)
  await click(/^Client update/)
  await click('Create workspace')
  await field('Client and project').fill('First tab')
  const other = await page.context().newPage()
  other.setDefaultTimeout(9000)
  await other.goto(page.url())
  const input = (name) => other.getByRole('textbox', { name, exact: true })
  await input('Client and project').fill('Second tab')
  await input('Entry title').fill('Private work')
  await input('Output').fill('Not yet saved')
  await page.route('**/api/desks/routine-assist', (r) => r.fulfill({ json: { result: plan } }))
  await click('Talk to Relay')
  await field('Tell Relay what to change').fill('Rename this workspace')
  await click('Suggest changes')
  await click('Apply changes')
  assert.equal(await field('Customer').inputValue(), 'First tab')
  const conflict = other.waitForResponse((r) => r.url().endsWith('/api/desks/routines') && r.status() === 409)
  await other.getByRole('button', { name: 'Save entry', exact: true }).click()
  await conflict
  await other.getByText(/Reload this page to get the latest version/).waitFor()
  await other.reload()
  assert.equal(await input('Customer').inputValue(), 'Second tab')
  assert.equal(await input('Output').inputValue(), 'Not yet saved')
  assert.equal(await other.getByRole('button', { name: 'Open Private work' }).count(), 0)
})
