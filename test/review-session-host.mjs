// Real compiled frontends, permission review and IndexedDB. No provider is needed.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const api = {
  id: 'next-total',
  description: 'Get the next review total',
  resources: ['store'],
  files: [],
  inputs: [],
  source:
    'function handle({store}) {const count=(store.count||0)+1;return {data:{total:count+40},store:{count}}}',
  tests: [{ input: '{}', expect: '{"total":41}' }],
}

const source = `function Workspace({call,result}) {
  const [notes,setNotes]=React.useState<string[]>([])
  const [number,setNumber]=React.useState(0)
  return <main>
    <h1>Review board</h1>
    <button onClick={()=>{setNotes([...notes,'Local note '+(number+1)]);setNumber(number+1)}}>Add local note</button>
    <button onClick={()=>call('next-total')}>Read total</button>
    {result?.ok && <button onClick={()=>setNotes([...notes,'Approved total '+(result.data.total+1)])}>Use approved total</button>}
    {notes.length ? <ul aria-label="Notes">{notes.map((note,i)=><li key={i}>{note}</li>)}</ul> : <p>No notes</p>}
  </main>
}`

const clean = [['Local note 1'], 1]
const reviewed = [['Local note 1', 'Approved total 42'], 1]
const edited = [['Local note 1', 'Approved total 42', 'Local note 2'], 2]

const surface = (page) => page.getByRole('region', { name: 'Workspace frontend', exact: true })
const button = (root, name) => root.getByRole('button', { name, exact: true })
const click = (root, name) => button(root, name).click()
const checkpoint = async (dialog) => JSON.parse(await dialog.locator('pre').innerText())

async function assertNotes(page, notes) {
  const app = surface(page)
  if (notes.length)
    await app
      .getByRole('listitem')
      .filter({ hasText: notes.at(-1) })
      .waitFor()
  else await app.getByText('No notes', { exact: true }).waitFor()
  assert.deepEqual(await app.getByRole('listitem').allTextContents(), notes)
}

async function fixture(t) {
  const relay = relayServer('review-session', { built: !process.argv.includes('--dev') })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(12000)
  const actions = []
  const designs = []
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    if (request.url() === url + '/api/component-api') actions.push(request.postDataJSON())
    if (request.url() === url + '/api/workspace-design') designs.push(request.postDataJSON())
  })
  await page.route(url + '/api/workspace-design', (route) => route.abort())
  await page.goto(url)
  await click(page, 'Switch workspace')
  await click(page, 'Operations')
  await click(page, 'Build with Codex')
  await click(page, 'Full workspace')
  await click(page, 'Frontend code')
  await page.getByLabel('Workspace.tsx').fill(source)
  await page.getByLabel('API definitions').fill(JSON.stringify([api]))
  await click(page, 'Preview TSX')
  await click(page, 'View preview')
  await click(surface(page), 'Keep frontend')
  await click(surface(page), 'Add local note')
  await assertNotes(page, clean[0])
  await click(await savedSessions(page, [clean]), 'Close app sessions')

  await click(surface(page), 'Read total')
  await click(page.getByRole('dialog', { name: 'Allow component action?' }), 'Allow once')
  await click(surface(page), 'Use approved total')
  await assertNotes(page, reviewed[0])
  assert.equal(actions.length, 1)
  return { page, relay, actions, designs, errors }
}

async function reviewSession(page, expected) {
  await click(surface(page), 'Review session')
  const dialog = page.getByRole('dialog', { name: 'Review session', exact: true })
  await dialog.locator('pre').waitFor()
  assert.deepEqual(await checkpoint(dialog), expected)
  return dialog
}

async function savedSessions(page, expected) {
  await click(surface(page), `App sessions (${expected.length})`)
  const dialog = page.getByRole('dialog', { name: 'App sessions', exact: true })
  const select = dialog.getByRole('combobox', { name: 'Choose a session', exact: true })
  await select.waitFor()
  assert.equal(await select.locator('option').count(), expected.length)
  for (const [index, entry] of expected.entries()) {
    await select.selectOption({ index })
    assert.equal(
      (await select.locator('option:checked').innerText()).includes('Reviewed copy'),
      entry !== clean,
    )
    if (await button(dialog, 'Show JSON').isVisible()) await click(dialog, 'Show JSON')
    assert.deepEqual(await checkpoint(dialog), entry)
  }
  return dialog
}

test('approved state is saved only after review and stays manual after resuming', async (t) => {
  const { page, relay, actions, designs, errors } = await fixture(t)
  let review = await reviewSession(page, reviewed)
  await click(review, 'Cancel')
  await review.waitFor({ state: 'hidden' })
  await click(await savedSessions(page, [clean]), 'Close app sessions')

  review = await reviewSession(page, reviewed)
  await click(review, 'Save local copy')
  await review.waitFor({ state: 'hidden' })
  await surface(page).getByText('Local copy saved. Session saving stays paused.', { exact: true }).waitFor()
  await click(await savedSessions(page, [reviewed, clean]), 'Close app sessions')
  await click(surface(page), 'Add local note')
  await assertNotes(page, edited[0])
  await click(await savedSessions(page, [reviewed, clean]), 'Close app sessions')

  await relay.restart(page)
  await assertNotes(page, [])
  const saved = await savedSessions(page, [reviewed, clean])
  await saved.getByRole('combobox', { name: 'Choose a session', exact: true }).selectOption({ index: 0 })
  await click(saved, 'Resume session')
  await saved.waitFor({ state: 'hidden' })
  await assertNotes(page, reviewed[0])
  assert.equal(await button(surface(page), 'Use approved total').count(), 0)
  assert.equal(await page.getByRole('dialog', { name: 'Allow component action?' }).count(), 0)

  await click(surface(page), 'Add local note')
  await assertNotes(page, edited[0])
  await click(await savedSessions(page, [reviewed, clean]), 'Close app sessions')
  review = await reviewSession(page, edited)
  await click(review, 'Save local copy')
  await review.waitFor({ state: 'hidden' })
  await click(await savedSessions(page, [edited, reviewed, clean]), 'Close app sessions')
  await page.reload()
  await assertNotes(page, [])
  await click(await savedSessions(page, [edited, reviewed, clean]), 'Close app sessions')
  assert.equal(actions.length, 1)
  assert.deepEqual(designs, [])
  assert.deepEqual(errors, [])
})

test('failed reviewed save preserves the live edits and the earlier clean copy', async (t) => {
  const { page, actions, designs, errors } = await fixture(t)
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === 'relay-frontend-sessions') {
        this.transaction.abort()
        return
      }
      return put.apply(this, args)
    }
  })
  const review = await reviewSession(page, reviewed)
  await click(review, 'Save local copy')
  await review.getByRole('alert').filter({ hasText: 'Could not save this copy.' }).waitFor()
  assert.deepEqual(await checkpoint(review), reviewed)
  await click(review, 'Cancel')
  await assertNotes(page, reviewed[0])
  await click(await savedSessions(page, [clean]), 'Close app sessions')
  await page.reload()
  await assertNotes(page, [])
  await click(await savedSessions(page, [clean]), 'Close app sessions')
  assert.equal(actions.length, 1)
  assert.deepEqual(designs, [])
  assert.deepEqual(errors, [])
})
