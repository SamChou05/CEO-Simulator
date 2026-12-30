// Real local workspaces and Chromium storage. Generation replies are scripted.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const field = (page, name = 'Describe your workspace') => page.getByRole('textbox', { name, exact: true })
const button = (root, name) => root.getByRole('button', { name, exact: true })
const click = (root, name) => button(root, name).click()
const shelf = (page) => page.getByRole('region', { name: 'Saved designer drafts' })
const saved = (page) => shelf(page).getByText('Saved on this device', { exact: true }).waitFor()
const canQuit = (page) =>
  page.evaluate(() => dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
async function setup(t) {
  const relay = relayServer('designer-edits', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  const errors = [],
    requests = []
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1140, height: 810 } })
  context.setDefaultTimeout(9000)
  context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)))
  await context.route('**/api/workspace-design', (route) => {
    requests.push(route.request().postDataJSON().request)
    return route.fulfill({
      json: {
        design: {
          name: 'Shifts',
          summary: 'A new rota',
          source: 'function Workspace(){return <h1>Shifts</h1>}',
          apis: [],
        },
      },
    })
  })
  t.after(() => assert.deepEqual(errors, []))
  async function open(workspace = 'Operations') {
    const page = await context.newPage()
    await page.goto(url + '/#personal')
    await field(page, 'Message Relay').waitFor()
    if (workspace !== 'Today') {
      await click(page, workspace)
      await click(page, 'Build with Codex')
      await field(page).waitFor()
    }
    return page
  }
  return { open, requests, relay }
}

test('two windows editing the same request fork it, preserve the other mode and reject stale removal', async (t) => {
  const { open, requests } = await setup(t)
  const first = await open()
  await field(first).fill('Add a chart to the sidebar')
  await saved(first)
  await click(first, 'Full workspace')
  await field(first).fill('Schedule desk coverage')
  await saved(first)
  const second = await open()
  const card = (p, label) => shelf(p).locator('.designer-copy').filter({ hasText: label })
  await click(card(second, 'Schedule desk coverage'), 'Reopen request')
  assert.equal(await field(second).inputValue(), 'Schedule desk coverage')
  const third = await open()
  await click(card(third, 'Schedule desk coverage'), 'Discard…')
  await field(first).fill('Schedule morning coverage')
  await saved(first)
  await button(second, 'Save separate copy').waitFor()
  await click(third, 'Discard copy')
  await shelf(third).getByRole('alert').filter({ hasText: 'changed' }).waitFor()
  await field(second).fill('Schedule evening coverage')
  await saved(second)
  await shelf(second)
    .getByText(/Your edits are in a separate copy/)
    .waitFor()
  await Promise.all([first.close(), second.close(), third.close()])
  const next = await open()
  await card(next, 'Schedule evening coverage').waitFor()
  assert.equal(await shelf(next).locator('.designer-copy').count(), 3)
  await click(card(next, 'Schedule morning coverage'), 'Reopen request')
  assert.equal(await field(next).inputValue(), 'Schedule morning coverage')
  await click(card(next, 'Add a chart'), 'Reopen request')
  assert.equal(await field(next).inputValue(), 'Add a chart to the sidebar')
  await click(card(next, 'Schedule evening coverage'), 'Discard…')
  await click(next, 'Discard copy')
  await card(next, 'Schedule evening coverage').waitFor({ state: 'hidden' })
  const other = await open('Content')
  assert.equal(await field(other).inputValue(), '')
  await field(other).fill('Content only')
  await saved(other)
  assert.equal(await button(other, 'Reopen request').count(), 0)
  const last = await open()
  await card(last, 'Schedule morning coverage').waitFor()
  assert.equal(await shelf(last).locator('.designer-copy').count(), 2)
  assert.deepEqual(requests, [])
})

async function blockStorage(page) {
  await page.evaluate(() => {
    const open = indexedDB.open.bind(indexedDB)
    indexedDB.open = (name, ...args) => {
      if (name === 'relay-designer') throw new Error('Simulated storage failure')
      return open(name, ...args)
    }
    window.restoreStorage = () => {
      indexedDB.open = open
    }
  })
}

test('a failed preview save preserves the request and guards Quit until retry succeeds', async (t) => {
  const { open, requests } = await setup(t)
  const page = await open()
  await click(page, 'Full workspace')
  await field(page).fill('Show shifts')
  await saved(page)
  await blockStorage(page)
  await click(page, 'Build frontend')
  await button(page, 'Retry save').waitFor()
  await button(page, 'View preview').waitFor()
  assert.equal(await field(page).inputValue(), 'Show shifts')
  assert.equal(await canQuit(page), false)
  await page.evaluate(() => window.restoreStorage())
  await click(page, 'Retry save')
  await saved(page)
  assert.equal(await canQuit(page), true)
  const other = await open()
  await button(other, 'Open design draft').waitFor()
  await click(other, 'Reopen request')
  assert.equal(await field(other).inputValue(), 'Show shifts')
  assert.deepEqual(requests, ['Show shifts'])
})

test('handoff with blocked designer storage leaves the original setup available', async (t) => {
  const { open, requests, relay } = await setup(t)
  const page = await open('Today')
  await click(page, 'Custom app')
  await field(page, 'App name').fill('Rota')
  await field(page, 'Describe your app').fill('Plan volunteer shifts')
  await page.getByText('Saved on this device', { exact: true }).waitFor()
  await blockStorage(page)
  await click(page, 'Continue to designer')
  await button(page, 'Retry save').waitFor()
  assert.equal(await field(page).inputValue(), 'Plan volunteer shifts')
  assert.equal(await canQuit(page), false)
  const other = await open('Today')
  await click(other, 'App setup · Rota')
  assert.equal(await field(other, 'Describe your app').inputValue(), 'Plan volunteer shifts')
  await click(other, 'Continue to designer')
  await saved(other)
  assert.equal((await relay.state()).customSpaces.length, 1)
  assert.deepEqual(requests, [])
})

test('routine change requests and dashboard prompts reopen independently without sending', async (t) => {
  const { open, requests } = await setup(t)
  const page = await open('Today')
  await page.getByRole('button', { name: /^Client update/ }).click()
  await click(page, 'Create workspace')
  await click(page, 'Talk to Relay')
  await field(page, 'Tell Relay what to change').fill('Add a due date')
  await saved(page)
  await click(page, 'Full workspace')
  await field(page).fill('Chart overdue work')
  await saved(page)
  const other = await open('Today')
  await click(other.getByRole('group', { name: 'Workspaces' }), 'Client update')
  await click(other, 'Talk to Relay')
  await click(
    shelf(other).locator('.designer-copy').filter({ hasText: 'Chart overdue work' }),
    'Reopen request',
  )
  assert.equal(await field(other).inputValue(), 'Chart overdue work')
  await click(other, 'Reopen request')
  assert.equal(await field(other, 'Tell Relay what to change').inputValue(), 'Add a due date')
  assert.deepEqual(requests, [])
})

test('Coding keeps layout and full workspace requests in their original projects', async (t) => {
  const { open, requests } = await setup(t)
  const page = await open('Today')
  await click(page, 'Coding')
  async function create(name) {
    await page.locator('.side-bottom').getByText('New project').click()
    await page.getByRole('dialog').getByLabel('Project name', { exact: true }).fill(name)
    await click(page, 'Create project')
    await page.locator('header h1').filter({ hasText: name }).waitFor()
  }
  async function customize() {
    await page.keyboard.press('ControlOrMeta+,')
    await click(page, 'Workspace')
    await field(page).waitFor()
  }
  await create('Planning A')
  await page.evaluate(() =>
    sessionStorage.setItem('relay:builder-prompt:coding', JSON.stringify('Legacy private layout')),
  )
  await customize()
  assert.equal(await field(page).inputValue(), '')
  await click(page, 'Recover earlier unassigned Coding prompt')
  await saved(page)
  assert.equal(await field(page).inputValue(), 'Legacy private layout')
  await click(page, 'Full workspace')
  await field(page).fill('Private dashboard')
  await saved(page)
  await page.keyboard.press('Escape')
  await create('Planning B')
  await customize()
  assert.equal(await field(page).inputValue(), '')
  await field(page).fill('Second layout')
  await saved(page)
  assert.equal(await button(page, 'Reopen request').count(), 0)
  await click(page, 'Full workspace')
  assert.equal(await field(page).inputValue(), '')
  await page.keyboard.press('Escape')
  await page.getByText('Planning A', { exact: true }).first().click()
  await page.locator('header h1').filter({ hasText: 'Planning A' }).waitFor()
  await customize()
  await click(page, 'Tools & layout')
  assert.equal(await field(page).inputValue(), 'Legacy private layout')
  await click(page, 'Full workspace')
  assert.equal(await field(page).inputValue(), 'Private dashboard')
  assert.deepEqual(requests, [])
})

test('Today checks the selected draft again when another window changed it without a notification', async (t) => {
  const { open, requests } = await setup(t)
  const editor = await open()
  await field(editor).fill('First set of private notes')
  await saved(editor)
  const today = await open('Today')
  await today.addInitScript(() => {
    delete window.BroadcastChannel
  })
  await today.reload()
  const draft = today.getByRole('button', { name: /^Unsent · Layout request · Operations/ })
  await draft.waitFor()
  await field(editor).fill('Newer private notes')
  await saved(editor)
  await draft.click()
  await shelf(today)
    .getByText(/This draft changed or was removed/)
    .waitFor()
  assert.equal(await field(today).inputValue(), '')
  await click(shelf(today), 'Reopen request')
  assert.equal(await field(today).inputValue(), 'Newer private notes')
  assert.deepEqual(requests, [])
})

test('Today updates draft results across windows and can retry a blocked local read', async (t) => {
  const { open, requests } = await setup(t)
  const editor = await open()
  const today = await open('Today')
  const recent = today.getByRole('region', { name: 'Continue working' })
  const card = recent.getByRole('button', { name: /Layout request · Operations/ })
  await field(editor).fill('Private message')
  await saved(editor)
  await card.waitFor()
  assert.doesNotMatch(await recent.innerText(), /Private message/)
  await field(editor).fill('')
  await card.waitFor({ state: 'hidden' })
  await field(editor).fill('Another message')
  await saved(editor)
  await card.waitFor()
  await blockStorage(today)
  await today.evaluate(() => window.dispatchEvent(new Event('focus')))
  await today.getByText(/Some workspace drafts couldn’t be loaded/).waitFor()
  await today.evaluate(() => window.restoreStorage())
  await click(today, 'Try again')
  await card.waitFor()
  await blockStorage(today)
  await click(today, 'All drafts')
  const dialog = today.getByRole('dialog', { name: 'Drafts' })
  await dialog.getByText(/Some workspace drafts couldn’t be loaded/).waitFor()
  assert.equal(await dialog.getByText('No drafts yet.').count(), 0)
  await today.evaluate(() => window.restoreStorage())
  await click(dialog, 'Try again')
  await dialog.getByRole('option', { name: /Layout request/ }).click()
  await today.waitForFunction(
    () => document.activeElement?.getAttribute('aria-label') === 'Describe your workspace',
  )
  assert.equal(await field(today).inputValue(), 'Another message')
  assert.deepEqual(requests, [])
})
