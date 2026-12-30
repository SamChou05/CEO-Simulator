// Offline browser checks against Relay's real TSX runtime and local recovery.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

function listApp(name) {
  return {
    name,
    summary: 'An editable list and a separate review action.',
    source: `function Workspace({call,result}) {
      const [items,setItems]=React.useState([])
      const [input,setInput]=React.useState('')
      const [reviews,setReviews]=React.useState(0)
      return <main>
        <h1>${name}</h1>
        <label>List entry<input value={input} onChange={event=>setInput(event.target.value)} /></label>
        <button disabled={!input.trim()} onClick={()=>{setItems([...items,input.trim()]);setInput('')}}>Add item</button>
        {items.length ? <ul aria-label="Entries">{items.map((item,i)=><li key={i}>{item}</li>)}</ul> : <p>No items yet</p>}
        <button onClick={()=>{setReviews(reviews+1);call('review-list',{count:items.length})}}>Review list</button>
        <p>Review attempts {reviews}</p>
        {result?.ok && <p>Reviewed {result.data.count} items</p>}
      </main>
    }`,
    apis: [
      {
        id: 'review-list',
        description: 'Review the number of items',
        resources: [],
        files: [],
        inputs: [{ name: 'count', type: 'number' }],
        source: 'function handle({input}) { return {data:{count:input.count}} }',
        tests: [{ input: '{"count":2}', expect: '{"count":2}' }],
      },
    ],
  }
}

const original = listApp('Release agenda')
const replacement = listApp('Packing list')
const surface = (page) => page.getByRole('region', { name: 'Workspace frontend', exact: true })
const field = (root, name) => root.getByRole('textbox', { name, exact: true })
const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const click = (root, name) => button(root, name).click()
const heading = (page, name) => surface(page).getByRole('heading', { name, exact: true })
const sessionMenu = (dialog) => dialog.getByRole('combobox', { name: 'Choose a session', exact: true })

async function fixture(t, coding = false) {
  const relay = relayServer('session-recovery', { built: !process.argv.includes('--dev') })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 } })
  context.setDefaultTimeout(12000)
  const errors = []
  const designs = []
  const actions = []
  context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)))
  context.on('request', (request) => {
    if (request.url() === url + '/api/component-api') actions.push(request.postDataJSON())
  })
  await context.route(url + '/api/workspace-design', (route) => {
    const request = route.request().postDataJSON()
    designs.push(request)
    if (request.request === 'Build list') return route.fulfill({ json: { design: original } })
    if (request.request === 'Replace list') return route.fulfill({ json: { design: replacement } })
    return route.fulfill({ status: 422, json: { error: 'Unexpected design request.' } })
  })

  const page = await context.newPage()
  await page.goto(url + (coding ? '' : '/#personal'))
  if (coding) {
    await button(page, 'Switch workspace').waitFor()
    await page.keyboard.press('ControlOrMeta+k')
    const search = page.getByRole('combobox', { name: 'Search workspace' })
    await search.fill('/ui full Build list')
    await search.press('Enter')
    await click(page, 'Build frontend')
  } else {
    await click(page, 'Custom app')
    await field(page, 'App name').fill('Session recovery')
    await field(page, 'Describe your app').fill('Build list')
    await click(page, 'Continue to designer')
    await click(page, 'Build preview')
  }
  await click(page, 'View preview')
  await heading(page, original.name).waitFor()

  async function restartAfterClose(closing) {
    await closing.close()
    await relay.stop()
    assert.equal(await relay.start(), url)
    const reopened = await context.newPage()
    await reopened.goto(url)
    return reopened
  }

  return { url, page, context, designs, actions, errors, restartAfterClose }
}

async function assertList(page, items) {
  const app = surface(page)
  if (items.length)
    await app.getByRole('list', { name: 'Entries' }).getByText(items.at(-1), { exact: true }).waitFor()
  else await app.getByText('No items yet', { exact: true }).waitFor()
  assert.deepEqual(await app.getByRole('listitem').allTextContents(), items)
}

async function addItem(page, item, expected) {
  const app = surface(page)
  await field(app, 'List entry').fill(item)
  await click(app, 'Add item')
  await assertList(page, expected)
}

async function appSessions(page) {
  await click(surface(page), /App sessions/)
  const dialog = page.getByRole('dialog', { name: 'App sessions', exact: true })
  await sessionMenu(dialog).waitFor()
  return dialog
}

async function sessionPreview(dialog, item, index = 0) {
  await sessionMenu(dialog).selectOption({ index })
  const preview = dialog.locator('pre').filter({ hasText: item })
  await preview.waitFor()
  return preview
}

async function resume(dialog) {
  await click(dialog, 'Resume session')
  await dialog.waitFor({ state: 'hidden' })
}

test('an installed session keeps preview edits and resumes after closing the tab and restarting Relay', async (t) => {
  const { page, designs, actions, errors, restartAfterClose } = await fixture(t)
  await addItem(page, 'Schedule the handoff', ['Schedule the handoff'])
  await click(surface(page), 'Use this app')
  await assertList(page, ['Schedule the handoff'])
  await addItem(page, 'Verify the delivery', ['Schedule the handoff', 'Verify the delivery'])
  await click(surface(page), 'Review list')
  await click(page.getByRole('dialog', { name: 'Allow component action?' }), 'Allow once')
  await surface(page).getByText('Reviewed 2 items', { exact: true }).waitFor()
  await surface(page).getByText('Review attempts 1', { exact: true }).waitFor()
  assert.equal(actions.length, 1)
  const saved = await appSessions(page)
  await sessionPreview(saved, 'Verify the delivery')
  await click(saved, 'Close app sessions')

  const reopened = await restartAfterClose(page)
  await heading(reopened, original.name).waitFor()
  await assertList(reopened, [])
  const recovery = await appSessions(reopened)
  const snapshot = await sessionPreview(recovery, 'Verify the delivery')
  assert.deepEqual((await snapshot.innerText()).split('\n'), [
    '• Schedule the handoff',
    '• Verify the delivery',
  ])
  await click(recovery, 'Show JSON')
  await button(recovery, 'Show text').waitFor()
  assert.deepEqual(JSON.parse(await snapshot.innerText()), [
    ['Schedule the handoff', 'Verify the delivery'],
    '',
    0,
  ])
  await resume(recovery)
  await assertList(reopened, ['Schedule the handoff', 'Verify the delivery'])
  await surface(reopened)
    .locator('p:visible')
    .filter({ hasText: /^Review attempts 0$/ })
    .waitFor()
  assert.equal(await reopened.getByRole('dialog', { name: 'Allow component action?' }).count(), 0)
  await addItem(reopened, 'Send the recap', ['Schedule the handoff', 'Verify the delivery', 'Send the recap'])
  await click(surface(reopened), 'Back to open work')
  await assertList(reopened, [])
  await click(surface(reopened), 'Return to resumed session')
  await assertList(reopened, ['Schedule the handoff', 'Verify the delivery', 'Send the recap'])
  assert.equal(designs.length, 1)
  assert.equal(actions.length, 1)
  assert.deepEqual(errors, [])
})

test('two tabs keep separate live sessions that can be inspected without merging edits', async (t) => {
  const { page, context, url, designs, actions, errors } = await fixture(t)
  await click(surface(page), 'Use this app')
  const other = await context.newPage()
  await other.goto(url)
  await assertList(other, [])
  await addItem(page, 'First tab note', ['First tab note'])
  await addItem(other, 'Second tab note', ['Second tab note'])
  const second = await appSessions(other)
  await sessionPreview(second, 'Second tab note')
  await click(second, 'Close app sessions')
  await addItem(page, 'First tab follow-up', ['First tab note', 'First tab follow-up'])
  const first = await appSessions(page)
  const latest = await sessionPreview(first, 'First tab follow-up')
  assert.doesNotMatch(await latest.innerText(), /Second tab note/)
  await click(first, 'Close app sessions')
  await assertList(other, ['Second tab note'])
  await other.close()

  const reopened = await context.newPage()
  await reopened.goto(url)
  await assertList(reopened, [])
  const sessions = await appSessions(reopened)
  await sessionPreview(sessions, 'First tab follow-up')
  const separateCopy = await sessionPreview(sessions, 'Second tab note', 1)
  assert.doesNotMatch(await separateCopy.innerText(), /First tab note|First tab follow-up/)
  await resume(sessions)
  await assertList(reopened, ['Second tab note'])
  await addItem(reopened, 'Second tab follow-up', ['Second tab note', 'Second tab follow-up'])
  await assertList(page, ['First tab note', 'First tab follow-up'])
  assert.equal(designs.length, 1)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('an earlier design session remains copyable after replacing the app and restarting Relay', async (t) => {
  const { page, context, url, designs, actions, errors, restartAfterClose } = await fixture(t)
  await click(surface(page), 'Use this app')
  await addItem(page, 'Old release agenda note', ['Old release agenda note'])
  const first = await appSessions(page)
  await sessionPreview(first, 'Old release agenda note')
  await click(first, 'Close app sessions')

  await click(surface(page), 'Edit app')
  const editor = page.getByRole('region', { name: 'Build a full workspace' })
  await field(editor, 'Describe your workspace').fill('Replace list')
  await click(editor, 'Update preview')
  await click(editor, 'View preview')
  await heading(page, replacement.name).waitFor()
  await click(surface(page), 'Use this app')
  await assertList(page, [])
  await addItem(page, 'New packing list note', ['New packing list note'])
  const second = await appSessions(page)
  await sessionPreview(second, 'New packing list note')
  await click(second, 'Close app sessions')

  const reopened = await restartAfterClose(page)
  await heading(reopened, replacement.name).waitFor()
  await assertList(reopened, [])
  const recovery = await appSessions(reopened)
  await sessionPreview(recovery, 'New packing list note')
  assert.ok(await button(recovery, 'Resume session').isEnabled())
  const earlier = await sessionPreview(recovery, 'Old release agenda note', 1)
  const incompatible = button(recovery, 'Resume session')
  if (await incompatible.isVisible()) assert.ok(await incompatible.isDisabled())
  assert.doesNotMatch(await earlier.innerText(), /New packing list note/)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: url })
  await click(recovery, 'Copy data')
  await recovery.getByText('Copied session data.', { exact: true }).waitFor()
  assert.equal(await reopened.evaluate(() => navigator.clipboard.readText()), await earlier.innerText())
  await click(recovery, 'Close app sessions')
  await assertList(reopened, [])
  const previous = await appSessions(reopened)
  await sessionPreview(previous, 'Old release agenda note', 1)
  await click(previous, 'Open earlier app')
  await previous.waitFor({ state: 'hidden' })
  await heading(reopened, original.name).waitFor()
  await assertList(reopened, ['Old release agenda note'])
  await click(surface(reopened), 'Review list')
  await surface(reopened).getByText('Action unavailable.', { exact: true }).waitFor()
  assert.equal(await reopened.getByRole('dialog', { name: 'Allow component action?' }).count(), 0)
  await click(surface(reopened), 'Back to open work')
  await heading(reopened, replacement.name).waitFor()
  await assertList(reopened, [])
  assert.equal(designs.length, 2)
  assert.doesNotMatch(JSON.stringify(designs), /Old release agenda note|New packing list note/)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('Coding restores list state in the project that ran the frontend', async (t) => {
  const { page, designs, actions, errors, restartAfterClose } = await fixture(t, true)
  await click(surface(page), 'Keep frontend')
  await addItem(page, 'Review the patch', ['Review the patch'])
  const saved = await appSessions(page)
  await sessionPreview(saved, 'Review the patch')
  await click(saved, 'Close app sessions')

  const reopened = await restartAfterClose(page)
  await heading(reopened, original.name).waitFor()
  await assertList(reopened, [])
  const recovery = await appSessions(reopened)
  await sessionPreview(recovery, 'Review the patch')
  await resume(recovery)
  await assertList(reopened, ['Review the patch'])
  await addItem(reopened, 'Run the tests', ['Review the patch', 'Run the tests'])
  assert.equal(designs.length, 1)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
