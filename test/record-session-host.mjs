// Production-browser coverage for record state in child components and app session recovery.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const tickets = [
  { id: 'release-104', title: 'Release brief', active: true, effort: 1 },
  { id: 'release-207', title: 'Accessibility review', active: false, effort: 2 },
  { id: 'release-301', title: 'Package assets', active: true, effort: 3 },
]
const [brief, accessibility, assets] = tickets
const briefNote = 'Coordinate final sign-off'
const accessibilityNote = 'Review contrast after the layout change'
const api = {
  id: 'audit-board',
  description: 'Audit the number of visible cards',
  resources: [],
  files: [],
  inputs: [{ name: 'visible', type: 'number' }],
  source: 'function handle({input}) { return {data:{visible:input.visible}} }',
  tests: [{ input: '{"visible":1}', expect: '{"visible":1}' }],
}

const boardSource = `
const tickets = ${JSON.stringify(tickets)}

function Ticket({ ticket, archive }) {
  const [note, setNote] = React.useRecordState(ticket.id, 'note', '')
  const [effort, setEffort] = React.useRecordState(ticket.id, 'effort', ticket.effort)
  return <li aria-label={ticket.title}>
    <h2>{ticket.title}</h2>
    <label>Notes<textarea value={note} onChange={event => setNote(event.target.value)} /></label>
    <p>Effort {effort}</p>
    <button onClick={() => setEffort(previous => previous + 1)}>Increase effort</button>
    <button onClick={() => archive(ticket.id)}>Archive card</button>
  </li>
}

function Workspace({ call, result }) {
  const [order, setOrder] = React.useState(tickets.map(ticket => ticket.id))
  const [activeOnly, setActiveOnly] = React.useState(false)
  const [audits, setAudits] = React.useState(0)
  const visible = order.map(id => tickets.find(ticket => ticket.id === id))
    .filter(ticket => !activeOnly || ticket.active)
  const archived = tickets.filter(ticket => !order.includes(ticket.id))
  return <main>
    <h1>Release board</h1>
    <button onClick={() => setOrder(ids => [...ids].reverse())}>Reverse order</button>
    <button onClick={() => setActiveOnly(active => !active)}>{activeOnly ? 'Show all cards' : 'Show active cards'}</button>
    {archived.map(ticket => <button key={ticket.id} onClick={() => setOrder(ids => [...ids, ticket.id])}>Restore {ticket.title}</button>)}
    <ul aria-label="Release cards">
      {visible.map(ticket => <Ticket key={ticket.id} ticket={ticket}
        archive={id => setOrder(ids => ids.filter(item => item !== id))} />)}
    </ul>
    <button onClick={() => { setAudits(count => count + 1); call('audit-board', { visible: visible.length }) }}>Audit board</button>
    <p>Audit attempts {audits}</p>
    {result?.ok && <p>Audited {result.data.visible} visible cards</p>}
  </main>
}`

const activeBoard = (page) => page.getByRole('region', { name: 'Workspace frontend', exact: true })
const button = (root, name) => root.getByRole('button', { name, exact: true })
const click = (root, name) => button(root, name).click()
const card = (page, ticket) => activeBoard(page).getByRole('listitem', { name: ticket.title, exact: true })
const note = (page, ticket) => card(page, ticket).getByRole('textbox', { name: 'Notes', exact: true })
const heading = (page, name) => activeBoard(page).getByRole('heading', { name, exact: true })
const editor = (page) => page.getByRole('region', { name: 'Build a full workspace', exact: true })

async function install(page, source, apis) {
  const design = editor(page)
  await click(design, 'Edit code')
  await design.getByLabel('Workspace.tsx').fill(source)
  await design.getByLabel('API definitions').fill(JSON.stringify(apis))
  await click(design, 'Preview TSX')
  await click(design, 'View preview')
  await click(activeBoard(page), 'Use this app')
}

async function fixture(t) {
  const relay = relayServer('record-session', { built: !process.argv.includes('--dev') })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 } })
  context.setDefaultTimeout(12000)
  const actions = []
  const designs = []
  const errors = []
  context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)))
  context.on('request', (request) => {
    if (request.url() === url + '/api/component-api') actions.push(request.postDataJSON())
    if (request.url() === url + '/api/workspace-design') designs.push(request.postDataJSON())
  })
  await context.route(url + '/api/workspace-design', (route) => route.abort())
  const page = await context.newPage()
  await page.goto(url + '/#personal')
  await click(page, 'Custom app')
  await page.getByLabel('App name', { exact: true }).fill('Release desk')
  await page.getByLabel('Describe your app', { exact: true }).fill('Track release tasks')
  await click(page, 'Continue to designer')
  await install(page, boardSource, [api])
  await heading(page, 'Release board').waitFor()

  async function restartAfterClose(closing) {
    await closing.close()
    await relay.stop()
    assert.equal(await relay.start(), url)
    const reopened = await context.newPage()
    await reopened.goto(url)
    return reopened
  }

  return { page, actions, designs, errors, restartAfterClose }
}

async function appSessions(page) {
  await click(activeBoard(page), 'App sessions (1)')
  const dialog = page.getByRole('dialog', { name: 'App sessions', exact: true })
  await dialog.locator('pre').waitFor()
  return dialog
}

async function checkpoint(dialog) {
  await click(dialog, 'Show JSON')
  return JSON.parse(await dialog.locator('pre').innerText())
}

async function assertOrder(page, ordered) {
  const list = activeBoard(page).getByRole('list', { name: 'Release cards', exact: true })
  const titles = list.getByRole('heading', { level: 2 })
  await titles.first().filter({ hasText: ordered[0].title }).waitFor()
  assert.deepEqual(
    await titles.allTextContents(),
    ordered.map((ticket) => ticket.title),
  )
}

test('child record edits start a session and follow their IDs through reorder, filter, archive and restart', async (t) => {
  const { page, actions, designs, errors, restartAfterClose } = await fixture(t)
  await assertOrder(page, tickets)
  assert.equal(
    await activeBoard(page)
      .getByRole('button', { name: /App sessions/ })
      .count(),
    0,
  )
  await note(page, brief).fill(briefNote)
  const started = await appSessions(page)
  assert.deepEqual(await checkpoint(started), {
    version: 1,
    root: [tickets.map((ticket) => ticket.id), false, 0],
    records: [[brief.id, 'note', briefNote]],
  })
  await click(started, 'Close app sessions')

  await note(page, accessibility).fill(accessibilityNote)
  await click(card(page, brief), 'Increase effort')
  await click(card(page, brief), 'Increase effort')
  await card(page, brief).getByText('Effort 3', { exact: true }).waitFor()
  await click(activeBoard(page), 'Reverse order')
  await assertOrder(page, [assets, accessibility, brief])
  assert.equal(await note(page, brief).inputValue(), briefNote)
  assert.equal(await note(page, accessibility).inputValue(), accessibilityNote)
  assert.equal(await note(page, assets).inputValue(), '')
  await card(page, accessibility).getByText('Effort 2', { exact: true }).waitFor()

  await click(activeBoard(page), 'Show active cards')
  await card(page, accessibility).waitFor({ state: 'hidden' })
  await assertOrder(page, [assets, brief])
  await click(activeBoard(page), 'Show all cards')
  await card(page, accessibility).waitFor()
  assert.equal(await note(page, accessibility).inputValue(), accessibilityNote)
  await click(card(page, brief), 'Archive card')
  await card(page, brief).waitFor({ state: 'hidden' })
  await click(activeBoard(page), 'Show active cards')
  await card(page, accessibility).waitFor({ state: 'hidden' })
  await assertOrder(page, [assets])

  const archived = {
    version: 1,
    root: [[assets.id, accessibility.id], true, 0],
    records: [
      [brief.id, 'note', briefNote],
      [accessibility.id, 'note', accessibilityNote],
      [brief.id, 'effort', 3],
    ],
  }
  const beforeRestart = await appSessions(page)
  assert.deepEqual(await checkpoint(beforeRestart), archived)
  await click(beforeRestart, 'Close app sessions')

  // The approved action occurs after the recoverable checkpoint. Opening the
  // checkpoint cannot repeat either its local counter update or the API call.
  await click(activeBoard(page), 'Audit board')
  await click(page.getByRole('dialog', { name: 'Allow component action?' }), 'Allow once')
  await activeBoard(page).getByText('Audited 1 visible cards', { exact: true }).waitFor()
  assert.equal(actions.length, 1)

  const reopened = await restartAfterClose(page)
  await assertOrder(reopened, tickets)
  assert.equal(await note(reopened, brief).inputValue(), '')
  const saved = await appSessions(reopened)
  assert.deepEqual(await checkpoint(saved), archived)
  await click(saved, 'Resume session')
  await saved.waitFor({ state: 'hidden' })
  await assertOrder(reopened, [assets])
  await activeBoard(reopened)
    .locator('p:visible')
    .filter({ hasText: /^Audit attempts 0$/ })
    .waitFor()
  assert.equal(await reopened.getByRole('dialog', { name: 'Allow component action?' }).count(), 0)
  await click(activeBoard(reopened), 'Show all cards')
  await card(reopened, accessibility).waitFor()
  await assertOrder(reopened, [assets, accessibility])
  assert.equal(await note(reopened, accessibility).inputValue(), accessibilityNote)
  await click(activeBoard(reopened), 'Restore Release brief')
  await card(reopened, brief).waitFor()
  await assertOrder(reopened, [assets, accessibility, brief])
  assert.equal(await note(reopened, brief).inputValue(), briefNote)
  await card(reopened, brief).getByText('Effort 3', { exact: true }).waitFor()
  await click(card(reopened, brief), 'Increase effort')
  await card(reopened, brief).getByText('Effort 4', { exact: true }).waitFor()
  assert.equal(await note(reopened, assets).inputValue(), '')
  assert.equal(actions.length, 1)
  assert.deepEqual(designs, [])
  assert.deepEqual(errors, [])
})

test('a record session opens with its earlier frontend after the workspace design changes', async (t) => {
  const { page, actions, designs, errors, restartAfterClose } = await fixture(t)
  await note(page, brief).fill(briefNote)
  const saved = await appSessions(page)
  assert.deepEqual(await checkpoint(saved), {
    version: 1,
    root: [tickets.map((ticket) => ticket.id), false, 0],
    records: [[brief.id, 'note', briefNote]],
  })
  await click(saved, 'Close app sessions')
  await click(activeBoard(page), 'Edit app')
  await install(
    page,
    'function Workspace() { return <main><h1>Release inbox</h1><p>No messages</p></main> }',
    [],
  )
  await heading(page, 'Release inbox').waitFor()

  const reopened = await restartAfterClose(page)
  await heading(reopened, 'Release inbox').waitFor()
  const history = await appSessions(reopened)
  assert.deepEqual((await checkpoint(history)).records, [[brief.id, 'note', briefNote]])
  const resume = button(history, 'Resume session')
  if (await resume.isVisible()) assert.ok(await resume.isDisabled())
  await click(history, 'Open earlier app')
  await history.waitFor({ state: 'hidden' })
  await heading(reopened, 'Release board').waitFor()
  assert.equal(await note(reopened, brief).inputValue(), briefNote)
  assert.equal(await note(reopened, accessibility).inputValue(), '')
  await click(activeBoard(reopened), 'Audit board')
  await activeBoard(reopened).getByText('Action unavailable.', { exact: true }).waitFor()
  await click(activeBoard(reopened), 'Back to open work')
  await heading(reopened, 'Release inbox').waitFor()
  assert.deepEqual(actions, [])
  assert.deepEqual(designs, [])
  assert.deepEqual(errors, [])
})

test('a single visible Notes field cannot silently inherit another card’s draft after restart', async (t) => {
  const { page, actions, designs, errors, restartAfterClose } = await fixture(t)
  const text = 'Check the sponsor assets before export'
  async function isolate(win, target) {
    await click(activeBoard(win), 'Reverse order')
    for (const ticket of tickets.filter((item) => item !== target)) {
      await click(card(win, ticket), 'Archive card')
      await card(win, ticket).waitFor({ state: 'hidden' })
    }
    await assertOrder(win, [target])
  }
  await isolate(page, assets)
  await note(page, assets).fill(text)
  await activeBoard(page)
    .getByRole('button', { name: /^Field drafts/ })
    .waitFor()
  const savedFields = await page.evaluate(() =>
    Object.keys(localStorage)
      .filter((key) => key.startsWith('relay:frontend-draft:'))
      .flatMap((key) => JSON.parse(localStorage.getItem(key)).fields),
  )
  assert.equal(savedFields.length, 1)
  assert.equal(savedFields[0].value, text)
  assert.equal(JSON.stringify(savedFields).includes(assets.title), false)
  const reopened = await restartAfterClose(page)
  await isolate(reopened, brief)
  const drafts = reopened.getByRole('dialog', { name: 'Field drafts' })
  const open = () =>
    activeBoard(reopened)
      .getByRole('button', { name: /^Field drafts/ })
      .click()
  const destination = drafts.getByRole('combobox', { name: /Destination for .*Notes/ })
  const restore = button(drafts, 'Restore fields')
  await open()
  await drafts.getByText(text, { exact: true }).waitFor()
  assert.equal(await destination.inputValue(), '')
  assert.ok(await restore.isDisabled())
  assert.ok(
    (await destination.locator('option').allTextContents()).some((label) => label.includes(brief.title)),
  )
  await click(drafts, 'Close field drafts')

  // Both controls say Notes. Pick the intended card by its title.
  await click(activeBoard(reopened), 'Restore ' + assets.title)
  await card(reopened, assets).waitFor()
  await open()
  assert.equal(await destination.inputValue(), '')
  const option = destination.getByRole('option', { name: new RegExp(assets.title) })
  await destination.selectOption(await option.getAttribute('value'))
  await restore.press('Enter')
  await drafts.waitFor({ state: 'hidden' })
  assert.equal(await note(reopened, assets).inputValue(), text)
  assert.equal(await note(reopened, brief).inputValue(), '')
  assert.deepEqual({ actions, designs, errors }, { actions: [], designs: [], errors: [] })
})
