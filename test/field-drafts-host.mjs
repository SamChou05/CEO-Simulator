// Real built Relay, QuickJS and Chromium. The designer responses are fixtures.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const original = {
  name: 'Release checklist',
  summary: 'Draft the release.',
  source: `function Workspace(){
 const [title,a]=React.useState(''),[notes,b]=React.useState(''),[risk,c]=React.useState(''),[ok,d]=React.useState(false),[stage,e]=React.useState('draft')
 const [items,set]=React.useState([])
 return <main>
 <label>Release title<input value={title} onChange={ev=>a(ev.target.value)}/></label>
 <label>Notes<textarea value={notes} onChange={ev=>b(ev.target.value)}/></label>
 <label>Risk<input value={risk} onChange={ev=>c(ev.target.value)}/></label>
 <label>Reviewed<input type="checkbox" checked={ok} onChange={ev=>d(ev.target.checked)}/></label>
 <label>Stage<select value={stage} onChange={ev=>e(ev.target.value)}><option value="draft">Draft</option><option value="ready">Ready</option></select></label>
 <button onClick={()=>set([...items,title])}>Pin title</button>
 <p>{items.join(', ')}</p>
 </main>}`,
  apis: [],
}
const updated = {
  name: 'Launch planner',
  summary: 'Move notes up and rename the title.',
  source: `function Workspace(){
 const [title,a]=React.useState(''),[notes,b]=React.useState(''),[ok,d]=React.useState(false),[stage,e]=React.useState('draft')
 return <main>
 <label>Notes<textarea value={notes} onChange={ev=>b(ev.target.value)}/></label>
 <label>Headline<input value={title} onChange={ev=>a(ev.target.value)}/></label>
 <label>Stage<select value={stage} onChange={ev=>e(ev.target.value)}><option value="draft">Draft</option><option value="ready">Ready</option></select></label>
 <label>Reviewed<input type="checkbox" checked={ok} onChange={ev=>d(ev.target.checked)}/></label>
 <p>{title} {notes} {ok?'approved':''} {stage}</p>
 </main>}`,
  apis: [],
}
const field = (page, name) => page.getByRole('textbox', { name, exact: true })
const click = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' }).click()
const dialog = (page) => page.getByRole('dialog', { name: 'Field drafts' })
async function drafts(page) {
  await click(page, /Field drafts/)
  await dialog(page).waitFor()
  return dialog(page)
}
async function fixture(t, coding = false) {
  const relay = relayServer('field-drafts', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1250, height: 820 } })
  const page = await context.newPage()
  context.setDefaultTimeout(8000)
  const errors = [],
    requests = []
  context.on('page', (p) => p.on('pageerror', (error) => errors.push(error.message)))
  page.on('pageerror', (error) => errors.push(error.message))
  context.on('request', (r) => {
    if (r.method() === 'POST') requests.push([r.url(), r.postData()])
  })
  await context.route('**/api/workspace-design', (route) => {
    const { request } = route.request().postDataJSON()
    return route.fulfill(
      request === 'Fail gracefully'
        ? { status: 500, json: { error: 'Could not build' } }
        : { json: { design: request === 'Start' ? original : updated } },
    )
  })
  await page.goto(url + (coding ? '' : '/#personal'))
  if (coding) {
    await page.getByRole('button', { name: 'Switch workspace' }).waitFor()
    await page.keyboard.press('ControlOrMeta+k')
    const search = page.getByRole('combobox', { name: 'Search workspace' })
    await search.fill('/ui full Start')
    await search.press('Enter')
    await click(page, 'Build frontend')
  } else {
    await click(page, 'Custom app')
    await field(page, 'App name').fill('Releases')
    await field(page, 'Describe your app').fill('Start')
    await click(page, 'Continue to designer')
    await click(page, 'Build preview')
  }
  await click(page, 'View preview')
  await field(page, 'Release title').waitFor()
  return { page, url, relay, context, requests, errors }
}

test('install a preview intact, then review and carry only selected fields into a redesigned app', async (t) => {
  const { page, relay, context, url, requests, errors } = await fixture(t)
  const type = (name, text) => field(page, name).fill(text)
  await type('Release title', 'Launch 39')
  await click(page, 'Pin title')
  await page.locator('.front-canvas p').getByText('Launch 39').waitFor()
  await click(page, 'Use this app')
  assert.equal(await field(page, 'Release title').inputValue(), 'Launch 39')
  assert.equal(await page.locator('.front-canvas p').innerText(), 'Launch 39')
  await type('Release title', 'Private build 40')
  await type('Notes', 'Private notes\nDo not send')
  await type('Risk', 'Private blocked review')
  await page.getByLabel('Reviewed').check()
  await page.getByRole('combobox', { name: 'Stage', exact: true }).selectOption('ready')
  await click(page, 'Edit app')
  const ask = field(page, 'Describe your workspace')
  await ask.fill('Fail gracefully')
  await click(page, 'Update preview')
  await page.getByText('Could not build', { exact: true }).waitFor()
  assert.equal(await field(page, 'Risk').inputValue(), 'Private blocked review')
  await ask.fill('Rearrange')
  await click(page, 'Update preview')
  await click(page, 'View preview')
  await click(page, 'Use this app')
  assert.equal(await field(page, 'Notes').inputValue(), '')
  await click(page, 'Previous session')
  assert.equal(await page.locator('.front-previous-canvas p').innerText(), 'Launch 39')
  assert.equal(await field(page, 'Risk').inputValue(), 'Private blocked review')
  await click(page, 'Back to current app')
  await page.close()
  const returned = await context.newPage()
  await returned.goto(url)
  await field(returned, 'Headline').waitFor()
  await relay.restart(returned)
  await field(returned, 'Headline').waitFor()
  await returned.setViewportSize({ width: 390, height: 820 })
  const box = await drafts(returned)
  assert.ok(await box.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await box.getByText('Private blocked review', { exact: true }).waitFor()
  const destination = (name) => box.getByLabel('Destination for ' + name, { exact: true })
  assert.equal(await destination('Notes').inputValue(), '')
  await destination('Notes').selectOption({ label: 'Notes' })
  await destination('Reviewed').selectOption({ label: 'Reviewed' })
  assert.equal(await destination('Release title').inputValue(), '')
  await destination('Release title').selectOption({ label: 'Notes' })
  assert.ok(await box.getByRole('button', { name: 'Restore fields' }).isDisabled())
  await destination('Release title').selectOption({ label: 'Headline' })
  await destination('Stage').selectOption({ label: 'Stage' })
  await click(box, 'Restore fields')
  await box.waitFor({ state: 'hidden' })
  assert.equal(await field(returned, 'Notes').inputValue(), 'Private notes\nDo not send')
  assert.equal(await field(returned, 'Headline').inputValue(), 'Private build 40')
  assert.ok(await returned.getByLabel('Reviewed').isChecked())
  assert.equal(await returned.getByRole('combobox', { name: 'Stage', exact: true }).inputValue(), 'ready')
  await drafts(returned)
  await box.getByText('Private blocked review', { exact: true }).waitFor()
  await click(box, 'Close field drafts')
  assert.doesNotMatch(JSON.stringify(requests), /Private notes|Private build|Private blocked|Launch 39/)
  assert.ok(!requests.some(([url]) => url.endsWith('/api/component-api')))
  assert.deepEqual(errors, [])
})

test('two tabs keep independent copies and stale recovery never overwrites a changed draft', async (t) => {
  const { page, context, url } = await fixture(t)
  await click(page, 'Use this app')
  const other = await context.newPage()
  await other.goto(url)
  await field(page, 'Notes').fill('First window')
  await field(other, 'Notes').fill('Second window')
  const box = await drafts(other)
  await box.getByText('Second window', { exact: true }).waitFor()
  await field(page, 'Notes').fill('First window again')
  // Wait for the other window's storage event to reorder the options while
  // keeping the draft under review selected. Its text alone hasn't changed.
  const menu = box.getByLabel('Choose a draft')
  await menu.locator('option:nth-child(2):checked').waitFor({ state: 'attached' })
  await box.getByText('Second window', { exact: true }).waitFor()
  await menu.selectOption({ index: 0 })
  await box.getByText('First window again', { exact: true }).waitFor()
  await field(page, 'Notes').fill('First window third edit')
  await box.getByText(/draft has changed/).waitFor()
  assert.ok(await box.getByRole('button', { name: 'Remove this draft' }).isDisabled())
  await click(box, 'Close field drafts')
  assert.equal(await field(other, 'Notes').inputValue(), 'Second window')
  await click(other, 'Today')
  assert.equal(await other.getByRole('button', { name: /Field drafts/ }).count(), 0)
})

test('Coding keeps a draft by project and quota failure leaves the latest copy accessible', async (t) => {
  const { page, errors } = await fixture(t, true)
  const canQuit = () => page.evaluate(() => dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
  await click(page, 'Keep frontend')
  await field(page, 'Notes').fill('Dev notes')
  await page.reload()
  await field(page, 'Notes').waitFor()
  const box = await drafts(page)
  await box.getByText('Dev notes', { exact: true }).waitFor()
  await click(box, 'Restore fields')
  await box.waitFor({ state: 'hidden' })
  assert.equal(await field(page, 'Notes').inputValue(), 'Dev notes')
  assert.equal(await canQuit(), true)
  await page.evaluate(() => {
    const original = Storage.prototype.setItem
    window.resumeSaving = () => {
      Storage.prototype.setItem = original
    }
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('relay:frontend-draft:')) throw new DOMException('Full', 'QuotaExceededError')
      return original.call(this, key, value)
    }
  })
  await field(page, 'Notes').fill('Not on disk')
  await page.getByText(/only in this tab/).waitFor()
  assert.equal(await canQuit(), false)
  await drafts(page)
  await box.getByText('Not on disk', { exact: true }).waitFor()
  await click(box, 'Retry save')
  await box.getByText(/Could not save/).waitFor()
  assert.equal(await canQuit(), false)
  await page.evaluate(() => window.resumeSaving())
  await click(box, 'Retry save')
  await box.getByText('Draft saved in this browser.').waitFor()
  assert.equal(await canQuit(), true)
  await page.reload()
  await field(page, 'Notes').waitFor()
  await drafts(page)
  await box.getByText('Not on disk', { exact: true }).waitFor()
  await click(box, 'Remove this draft')
  await click(box, 'Delete draft')
  await box.getByText('Dev notes', { exact: true }).waitFor()
  await click(box, 'Close field drafts')
  assert.equal(await canQuit(), true)
  assert.deepEqual(errors, [])
})

test('Today opens Coding directly and preserves unfinished release notes on return', async (t) => {
  const relay = relayServer('release-notes', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1200, height: 850 } })
  page.setDefaultTimeout(8000)
  await page.goto(url + '/#personal')
  await click(page, 'Writing routine')
  await field(page, 'Describe your routine').fill('Summarize release v3.12')
  await click(page, 'Software project')
  await page.getByRole('button', { name: 'Switch workspace' }).waitFor()
  await click(page, 'Personal workspaces')
  assert.equal(await field(page, 'Describe your routine').inputValue(), 'Summarize release v3.12')
  await click(page, /^Release notes/)
  await click(page, 'Create workspace')
  await field(page, 'Changes shipped').fill('Draft PR #41')
  await click(page, 'Coding')
  await click(page, 'Switch workspace')
  await click(page, 'Release notes')
  assert.equal(await field(page, 'Changes shipped').inputValue(), 'Draft PR #41')
})

test('switching records preserves the first note and uncontrolled text stays copy-only', async (t) => {
  const { page } = await fixture(t)
  await page.route('**/api/workspace-design', (route) =>
    route.fulfill({
      json: {
        design: {
          ...original,
          source: `function Workspace(){
 const [ticket,pick]=React.useState('1')
 const [text,edit]=React.useState('')
 const [extra,set]=React.useState('')
 return <main><label>Ticket<select value={ticket} onChange={e=>{pick(e.target.value);edit('')}}><option value="1">One</option><option value="2">Two</option></select></label>
 <label>Note<input value={text} onChange={e=>edit(e.target.value)}/></label>
 <label>Scratch<input defaultValue={extra} onChange={e=>set(e.target.value)}/></label></main>}`,
        },
      },
    }),
  )
  await click(page, 'Edit app')
  await field(page, 'Describe your workspace').fill('Switch records')
  await page.locator('.front-editor').getByRole('button', { name: 'Update preview' }).click()
  await page.getByRole('combobox', { name: 'Ticket' }).waitFor()
  await click(page, 'View preview')
  await click(page, 'Use this app')
  await field(page, 'Note').fill('Note for ticket one')
  await page.getByRole('combobox', { name: 'Ticket' }).selectOption('2')
  await field(page, 'Note').fill('Note for ticket two')
  await field(page, 'Scratch').fill('Copy this')
  await page.reload()
  await field(page, 'Note').waitFor()
  const box = await drafts(page)
  await box.getByText('Note for ticket two', { exact: true }).waitFor()
  await box.getByText(/A saved choice differs/).waitFor()
  assert.equal(await box.getByLabel('Destination for Note', { exact: true }).inputValue(), '')
  assert.ok(await box.getByRole('button', { name: 'Restore fields' }).isDisabled())
  assert.equal(
    await box.getByLabel('Destination for Scratch').locator('option', { hasText: 'Scratch' }).count(),
    0,
  )
  await box.getByLabel('Choose a draft').selectOption({ index: 1 })
  await box.getByText('Note for ticket one', { exact: true }).waitFor()
  assert.equal(await box.getByText('Note for ticket two', { exact: true }).count(), 0)
})

test('Coding can resume an uninstalled design and unsent request in the same project after reload', async (t) => {
  const { page, requests, errors } = await fixture(t, true)
  await field(page, 'Notes').fill('Uninstalled patch')
  await click(page, 'Edit frontend')
  await field(page, 'Describe your workspace').fill('Add review status')
  await page.reload()
  await page.getByRole('button', { name: 'Switch workspace' }).waitFor()
  assert.equal(await field(page, 'Notes').count(), 0)
  await page.keyboard.press('ControlOrMeta+k')
  const search = page.getByRole('combobox', { name: 'Search workspace' })
  await search.fill('/ui full')
  await search.press('Enter')
  await page.getByRole('button', { name: 'Resume design draft' }).waitFor()
  assert.equal(await field(page, 'Describe your workspace').inputValue(), 'Add review status')
  const keys = await page.evaluate(() => Object.keys(sessionStorage))
  assert.ok(keys.includes('relay:frontend-design-draft:v1:coding:demo'))
  assert.ok(keys.includes('relay:frontend-prompt:coding:demo'))
  await click(page, 'Resume design draft')
  await click(page, 'View preview')
  const box = await drafts(page)
  await box.getByText('Uninstalled patch', { exact: true }).waitFor()
  await click(box, 'Restore fields')
  await box.waitFor({ state: 'hidden' })
  assert.equal(await field(page, 'Notes').inputValue(), 'Uninstalled patch')
  assert.equal(requests.filter(([url]) => url.endsWith('/api/workspace-design')).length, 1)
  assert.deepEqual(errors, [])
})
