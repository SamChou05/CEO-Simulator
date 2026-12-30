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
  await field('Entry title').fill('Work in progress')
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
  await page
    .getByRole('region', { name: 'Continue working' })
    .getByRole('button', { name: /Entry · Work in progress/ })
    .click()
  assert.equal(await field('Output').inputValue(), 'Unfinished draft')
  assert.equal(await note.count(), 0)
  await click('Back to app')
  assert.equal(await note.inputValue(), 'Unsaved in the app')
  await click('Today')
  await page.getByLabel('Saved routines').getByRole('button', { name: 'Client update' }).click()
  assert.equal(await note.inputValue(), 'Unsaved in the app')
  await click('Edit app')
  await field('Describe your workspace').fill('Rearrange the board')
  await click('Update preview')
  await click('View preview')
  await page.getByRole('button', { name: /Field drafts/ }).waitFor()
  assert.doesNotMatch(JSON.stringify(requests), /Unsaved in the app/)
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
  assert.ok(await other.getByRole('button', { name: 'Draft with Codex' }).isDisabled())
  await other.reload()
  assert.equal(await input('Customer').inputValue(), 'Second tab')
  assert.equal(await input('Output').inputValue(), 'Not yet saved')
  assert.equal(await other.getByRole('button', { name: 'Open Private work' }).count(), 0)
})

test('drafting before any save detects a peer reshape and preserves the removed field for restore', async (t) => {
  const { page, click, field, errors } = await setup(t)
  await click(/^Client update/)
  await click('Create workspace')
  await field('Client and project').fill('First client')
  await field('Entry title').fill('Local title')
  await field('Output').fill('Written locally')
  const peer = await page.context().newPage()
  peer.setDefaultTimeout(9000)
  const press = (name) => peer.getByRole('button', { name, exact: true }).click()
  await peer.goto(page.url())
  await peer.route('**/api/desks/routine-assist', (route) => route.fulfill({ json: { result: plan } }))
  await peer.getByLabel('Client and project').fill('Another client')
  await press('Talk to Relay')
  await peer.getByLabel('Tell Relay what to change').fill('Remove decisions and add a budget')
  await press('Suggest changes')
  await peer.getByRole('button', { name: 'Apply changes' }).waitFor()
  await field('Decisions needed').fill('Private decision during review')
  await press('Apply changes')
  await peer.getByRole('textbox', { name: 'Budget' }).fill('Peer budget')

  // Exercise the actual loopback route, without a save conflict or reconnect first.
  const response = page.waitForResponse((r) => r.url().endsWith('/api/desks/routine-assist'))
  await click('Draft with Codex')
  assert.equal((await response).status(), 409)
  await page.getByText(/Reload this page to get the latest version/).waitFor()
  assert.ok(await page.getByRole('button', { name: 'Draft with Codex' }).isDisabled())
  assert.ok(await page.getByRole('button', { name: 'Save entry', exact: true }).isDisabled())
  assert.equal(await field('Decisions needed').inputValue(), 'Private decision during review')
  await field('Output').fill('Kept editing after the conflict')
  await page.reload()
  assert.equal(await field('Customer').inputValue(), 'First client')
  assert.equal(await field('Budget').inputValue(), '')
  await page.getByText('Private decision during review', { exact: true }).waitFor()
  const sent = page.waitForRequest('**/api/desks/routine-assist')
  await page.route('**/api/desks/routine-assist', (route) =>
    route.fulfill({ json: { result: { title: 'Suggestion', output: 'For review' } } }),
  )
  await click('Draft with Codex')
  const body = (await sent).postDataJSON()
  assert.equal(body.revision, 2)
  assert.deepEqual(body.inputs, ['', 'First client', ''])
  await click('Dismiss draft')
  await peer.getByText(/Setup history/).click()
  await press('Review v1')
  await press('Restore setup')
  await peer.getByRole('textbox', { name: 'Decisions needed' }).waitFor()
  await page.reload()
  assert.equal(await field('Decisions needed').inputValue(), 'Private decision during review')
  assert.equal(await field('Entry title').inputValue(), 'Local title')
  assert.equal(await field('Output').inputValue(), 'Kept editing after the conflict')
  assert.deepEqual(errors, [])
})

test('recheck field matches after another window replaced a field with the same name', async (t) => {
  const { page, click, field, errors } = await setup(t)
  await click(/^Client update/)
  await click('Create workspace')
  await field('Client and project').fill('Client A')
  await field('Progress this week').fill('Work in progress')
  await field('Decisions needed').fill('A private decision')
  await page.route('**/api/desks/routine-assist', (r) => r.fulfill({ json: { result: plan } }))
  await click('Talk to Relay')
  await field('Tell Relay what to change').fill('Make this a Friday note.')
  await click('Suggest changes')
  const source = (name) => page.getByLabel('Source for ' + name, { exact: true })
  await source('Budget').selectOption('2')
  const saved = page.getByLabel('Saved designer drafts').getByText('Saved on this device', { exact: true })
  await saved.waitFor()
  const other = await page.context().newPage()
  other.setDefaultTimeout(9000)
  const replacement = {
    ...plan,
    routine: {
      ...plan.routine,
      name: 'Project news',
      fields: ['Current progress', 'Decisions needed', 'Customer name'],
    },
    sources: [1, -1, 0],
  }
  await other.route('**/api/desks/routine-assist', (r) => r.fulfill({ json: { result: replacement } }))
  await other.goto(page.url())
  const press = (name) => other.getByRole('button', { name, exact: true }).click()
  await press('Talk to Relay')
  await other.getByLabel('Tell Relay what to change').fill('Start over with a new decision field.')
  await press('Suggest changes')
  await press('View unfinished entries')
  assert.match(
    await other.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    /^Review draft:/,
  )
  await press('Apply changes')
  await other.getByRole('textbox', { name: 'Current progress', exact: true }).waitFor()
  const conflict = page.waitForResponse((r) => r.url().endsWith('/api/desks/routines') && r.status() === 409)
  await click('Apply changes')
  await conflict
  await page.getByRole('button', { name: 'Review latest fields' }).waitFor()
  assert.equal(await field('Current progress').inputValue(), 'Work in progress')
  assert.equal(
    await page.locator('.routine-layout').getByRole('textbox', { name: 'Decisions needed' }).inputValue(),
    '',
  )
  await page.reload()
  await click('Talk to Relay')
  assert.equal(await source('Budget').inputValue(), '2')
  assert.equal(await source('Budget').isDisabled(), true)
  assert.equal(await page.getByRole('button', { name: 'Apply changes' }).isDisabled(), true)
  await click('Review latest fields')
  assert.deepEqual(
    await Promise.all(['Highlights', 'Customer', 'Budget'].map((name) => source(name).inputValue())),
    ['0', '2', '-1'],
  )
  await click('Apply changes')
  assert.equal(await field('Budget').inputValue(), '')
  assert.equal(await field('Highlights').inputValue(), 'Work in progress')
  assert.equal(await field('Customer').inputValue(), 'Client A')
  await page.getByText('A private decision', { exact: true }).waitFor()
  await page.getByText(/Setup history/).click()
  await click('Review v1')
  await saved.waitFor()
  await page.reload()
  await click('Talk to Relay')
  await click('Restore setup')
  assert.equal(await field('Decisions needed').inputValue(), 'A private decision')
  assert.deepEqual(errors, [])
})

test('a failed proposal save keeps the original request and protects the window until retry', async (t) => {
  const { page, click, field, errors } = await setup(t)
  await click(/^Client update/)
  await click('Create workspace')
  await click('Talk to Relay')
  const ask = field('Tell Relay what to change')
  const text = 'Make this a Friday note.'
  await ask.fill(text)
  const saved = page.getByLabel('Saved designer drafts').getByText('Saved on this device', { exact: true })
  await saved.waitFor()
  let calls = 0
  await page.route('**/api/desks/routine-assist', async (r) => {
    calls++
    await page.evaluate(() => {
      const open = indexedDB.open.bind(indexedDB)
      indexedDB.open = (db, ...args) => {
        if (db === 'relay-designer') throw Error('Storage unavailable')
        return open(db, ...args)
      }
    })
    await r.fulfill({ json: { result: plan } })
  })
  const canQuit = () =>
    page.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
  await click('Suggest changes')
  await page.getByText(/Couldn’t save designer changes/).waitFor()
  assert.equal(await ask.inputValue(), text)
  assert.equal(await canQuit(), false)
  await page.evaluate(() => {
    delete indexedDB.open
  })
  await click('Retry save')
  await saved.waitFor()
  assert.equal(await canQuit(), true)
  await page.reload()
  await click('Talk to Relay')
  assert.equal(await ask.inputValue(), text)
  assert.equal(await page.getByLabel('Source for Budget').inputValue(), '-1')
  assert.equal(calls, 1)
  assert.deepEqual(errors, [])
})

test('set a proposal aside and compare a second idea without carrying over the first plan', async (t) => {
  const { page, click, field, errors } = await setup(t)
  const requests = []
  await page.route('**/api/desks/routine-assist', (r) => {
    requests.push(r.request().postDataJSON())
    const result =
      requests.length === 1 ? plan : { ...plan, routine: { ...plan.routine, name: 'Monday notes' } }
    return r.fulfill({ json: { result } })
  })
  await click(/^Client update/)
  await click('Create workspace')
  await click('Talk to Relay')
  const ask = field('Tell Relay what to change')
  await ask.fill('Write a Friday update')
  await click('Suggest changes')
  const budget = page.getByLabel('Source for Budget')
  await budget.selectOption('2')
  await click('Set aside')
  await ask.fill('Write a Monday update instead')
  await click('Suggest changes')
  await click('Set aside')
  await page.reload()
  await click('Talk to Relay')
  const openCopy = (title) =>
    page
      .locator('.designer-copy')
      .filter({ hasText: title })
      .getByRole('button', { name: 'Open proposal' })
      .click()
  await openCopy('Friday notes')
  assert.equal(await budget.inputValue(), '2')
  await click('Set aside')
  await openCopy('Monday notes')
  assert.equal(await budget.inputValue(), '-1')
  await click('Today')
  await page.getByRole('button', { name: /Proposal · Friday notes/ }).click()
  await page.getByText('Set aside the open proposal before opening another.').waitFor()
  assert.equal(await budget.inputValue(), '-1')
  await click('Discard changes')
  await openCopy('Friday notes')
  assert.equal(await budget.inputValue(), '2')
  assert.equal(requests.length, 2)
  assert.equal(requests[1].previous, undefined)
  assert.deepEqual(errors, [])
})

test('starting from history keeps the current work through cancellation, storage failure and a stale selection', async (t) => {
  const { page, click, field, errors } = await setup(t)
  await click(/^Client update/)
  await click('Create workspace')
  await field('Client and project').fill('Friday notes')
  await field('Entry title').fill('Friday report')
  await field('Output').fill('Archived')
  await click('Save entry')
  const next = page.getByRole('button', { name: 'Start next entry from Friday report' })
  await next.waitFor()
  assert.ok((await next.locator('..').boundingBox()).height < 70)
  await click('Clear for next')
  await field('Entry title').fill('Current report')
  await field('Output').fill('Unfinished')
  const choose = async () => {
    await next.click()
    await page.getByLabel('Reuse Client and project').check()
  }
  await choose()
  await page.keyboard.press('Escape')
  assert.equal(await field('Output').inputValue(), 'Unfinished')

  // Cancel even after the workspace check is in flight.
  await choose()
  const delayed = Promise.withResolvers()
  await page.route('**/api/desks/routines', (route) => delayed.resolve(route), { times: 1 })
  await click('Start draft')
  const route = await delayed.promise
  assert.equal(route.request().postDataJSON().action, 'inspect')
  const canceled = page.waitForEvent('requestfailed', (request) => request === route.request())
  await click('Cancel')
  await canceled
  assert.equal(await field('Output').inputValue(), 'Unfinished')

  await page.evaluate(() => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('relay:routine-recovery:')) throw new DOMException('Full', 'QuotaExceededError')
      write.call(this, key, value)
    }
  })
  await field('Output').fill('New text with storage blocked')
  await choose()
  await click('Start draft')
  const alert = page.getByRole('dialog').getByRole('alert')
  await alert.getByText(/current entry is still open/).waitFor()
  await click('Cancel')
  await click('Open Friday report')
  await click('Open entry')
  await alert.getByText(/current entry is still open/).waitFor()
  await click('Cancel')
  assert.equal(await field('Output').inputValue(), 'New text with storage blocked')
  await page.reload()
  await click('Open Friday report')
  await click('Open entry')
  assert.equal(await field('Output').inputValue(), 'Archived')
  await click('Review draft: Current report')
  await click('Reopen draft')
  assert.equal(await field('Output').inputValue(), 'New text with storage blocked')

  await choose()
  const other = await page.context().newPage()
  other.setDefaultTimeout(9000)
  await other.goto(page.url())
  await other.getByRole('button', { name: 'Remove Friday report' }).click()
  await other.getByRole('button', { name: 'Remove entry' }).click()
  await other.getByText('Entry removed from history.').waitFor()
  await click('Start draft')
  await alert.getByText(/saved entry changed/).waitFor()
  await click('Cancel')
  assert.equal(await field('Output').inputValue(), 'New text with storage blocked')
  assert.deepEqual(errors, [])
})

test('a missing save receipt reconciles only the complete matching snapshot after reload', async (t) => {
  const { page, click, field, errors } = await setup(t)
  await click(/^Client update/)
  await click('Create workspace')
  await field('Entry title').fill('Friday report')
  await field('Client and project').fill('Juniper')
  await field('Output').fill('Week one')
  const saves = []
  // Keep the history stream offline too, so the lost receipt still needs
  // reconciliation after reload even on a fast machine.
  let offline = true
  await page.route('**/api/desks/routines', async (route) => {
    if (offline && route.request().postDataJSON().action === 'inspect') return route.abort()
    if (route.request().postDataJSON().action !== 'save') return route.continue()
    const response = await route.fetch()
    saves.push(response.status())
    await route.abort()
  })
  await click('Save entry')
  await page.locator('.routine-entry [role=alert]').waitFor()
  assert.deepEqual(saves, [200])
  const keys = await page.evaluate(() => {
    const key = Object.keys(localStorage).find((key) => key.startsWith('relay:routine-recovery:'))
    const prefix = key.slice(0, key.lastIndexOf(':') + 1)
    const stored = JSON.parse(localStorage.getItem(key))
    if (!stored.editor.pending) throw Error('Missing retry information')
    function add(patch) {
      const other = prefix + crypto.randomUUID()
      const editor = { ...stored.editor, ...patch }
      localStorage.setItem(other, JSON.stringify({ editor, updatedAt: Date.now() }))
      return other
    }
    return {
      exact: [key, add({})],
      retain: [
        add({ pending: undefined }),
        add({ pending: { ...stored.editor.pending, revision: 2 } }),
        add({ output: 'Still editing' }),
        add({ fields: [{ ...stored.editor.fields[0], value: 'Other client' }] }),
        add({ fields: [...stored.editor.fields, { id: 'retired', label: 'Removed', value: 'Keep this' }] }),
      ],
    }
  })
  offline = false
  await page.reload()
  await page.getByRole('button', { name: 'Open Friday report' }).waitFor()
  await page.waitForFunction((keys) => keys.every((key) => localStorage.getItem(key) === null), keys.exact)
  assert.ok(
    await page.evaluate((keys) => keys.every((key) => localStorage.getItem(key) !== null), keys.retain),
  )
  assert.equal(await field('Output').inputValue(), 'Week one')
  assert.equal(await page.locator('.routine-state').innerText(), 'Saved')
  assert.deepEqual(saves, [200])
  assert.deepEqual(errors, [])
})
