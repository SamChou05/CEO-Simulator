import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

test('desktop panes keep unsent work across workspaces, projects, tab moves, popouts and a full restart', async (t) => {
  const relay = relayServer('pane-workspaces', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  const requests = []
  const errors = []
  async function launch() {
    browser = await chromium.launchPersistentContext(join(relay.home, 'chromium'), {
      viewport: { width: 1170, height: 760 },
    })
    browser.setDefaultTimeout(5000)
    browser.on('request', (req) => {
      if (req.url().includes('-assist')) requests.push(req.url())
    })
    const page = browser.pages()[0] ?? (await browser.newPage())
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(url + '/#personal')
    return page
  }
  let page = await launch()
  const click = (name, owner = page) => button(owner, name).click()
  const pane = (n) => page.getByRole('region', { name: 'Pane ' + n, exact: true })
  const chat = (n) => pane(n).getByRole('textbox', { name: 'Message', exact: true })
  const doc = (owner = page) => owner.getByLabel('Document text', { exact: true })
  const waitForWrites = () => page.locator('.pane-saving').waitFor({ state: 'hidden' })
  const workspaces = async (from, to) => {
    await click('Switch workspace · ' + from)
    await click(to, page.locator('.pane-space'))
    await button(page, 'Switch workspace · ' + to).waitFor()
  }
  const first = 'Review requested for Tuesday delivery'
  const second = 'Other thread — do not send.'
  const note = 'Revised note in the detached editor'
  async function saveLayout(name) {
    await click('Layouts')
    await page.getByLabel('Layout name').fill(name)
    await click('Save layout')
    await button(page, 'Restore ' + name).waitFor()
    await click('Close layouts')
  }
  await click('Open panes')
  await click('Split right')
  await chat(2).fill(first)
  await waitForWrites()
  await page.reload()
  await chat(2).and(page.locator(':focus')).waitFor()
  await page.keyboard.type('!')
  assert.equal(await chat(2).inputValue(), first + '!')
  await page.keyboard.press('Backspace')
  await waitForWrites()
  await click('Split below', pane(2))
  await chat(3).fill(second)
  await waitForWrites()
  await click('New project')
  await page.getByLabel('Project name').fill('Client intake')
  await click('Create project')
  await chat(1).fill('Separate project')
  await waitForWrites()
  await click('Main', page.getByRole('navigation', { name: 'Projects' }))
  assert.equal(await chat(2).inputValue(), first)
  assert.equal(await chat(3).inputValue(), second)
  await click('Open tab', pane(2))
  await click('Document', pane(2))
  await doc().fill('Original note')
  await waitForWrites()
  await saveLayout('Compare')
  await click('Tab actions', pane(2))
  await pane(2)
    .getByRole('button', { name: /Move to pane 3/ })
    .click()
  await doc(pane(3)).waitFor()
  const tabId = await pane(3).getByRole('tab', { name: 'Document' }).getAttribute('id')
  await saveLayout('Drafting')
  const popped = browser.waitForEvent('page')
  await click('Pop out Document', pane(3))
  const win = await popped
  await doc(win).waitFor()
  assert.equal(await doc(win).inputValue(), 'Original note')
  await doc(win).fill(note)
  await poll(async () => (await doc().inputValue()) === note, 'live popout revision')
  await win.close()
  await click('Close Document', pane(3))
  assert.equal(await chat(3).inputValue(), second)
  await click('Restore Document')
  await doc().waitFor()
  assert.equal(await doc().inputValue(), note)
  assert.equal(await page.getByRole('tab', { name: 'Document' }).getAttribute('id'), tabId)
  await waitForWrites()
  await workspaces('Today', 'Coding')
  await click('Split right', pane(1))
  await chat(2).fill('Review a patch on a different project.')
  await waitForWrites()
  await workspaces('Coding', 'Operations')
  await click('Split below')
  assert.equal(await chat(2).inputValue(), '')
  await chat(2).fill('Plan the weekend shift')
  await waitForWrites()
  await workspaces('Operations', 'Today')
  await doc().and(page.locator(':focus')).waitFor()
  assert.equal(await doc().inputValue(), note)
  const question = 'What is still missing for this delivery?'
  await click('Ask across panes')
  await page.getByRole('textbox', { name: 'Ask across panes' }).fill(question)
  await page.getByLabel('All panes', { exact: true }).check()
  await click('Close pane review')
  await click('Collapse sidebar')
  await button(page, 'Expand sidebar').waitFor()
  await browser.close()
  await relay.stop()
  assert.equal(await relay.start(), url)
  page = await launch()
  await button(page, 'Expand sidebar').waitFor()
  await doc().and(page.locator(':focus')).waitFor()
  await page.keyboard.type('!')
  assert.equal(await doc().inputValue(), note + '!')
  await page.keyboard.press('Backspace')
  await waitForWrites()
  assert.equal(await doc().inputValue(), note)
  assert.equal(await page.getByRole('tab', { name: 'Document' }).getAttribute('id'), tabId)
  await click('Ask across panes')
  await page.getByText('Unfinished requests (1)').click()
  await click('Resume request')
  await button(page, 'Resume request').waitFor({ state: 'hidden' })
  assert.equal(await page.getByRole('textbox', { name: 'Ask across panes' }).inputValue(), question)
  assert.equal(await page.getByLabel('All panes', { exact: true }).isChecked(), false)
  await click('Close pane review')
  await click('Layouts')
  await click('Restore Compare')
  assert.equal(await doc(pane(2)).inputValue(), note)
  await click('Layouts')
  await click('Restore Drafting')
  assert.equal(await doc(pane(3)).inputValue(), note)
  await click('Expand sidebar')
  await click('Client intake', page.getByRole('navigation', { name: 'Projects' }))
  assert.equal(await chat(1).inputValue(), 'Separate project')
  await workspaces('Today', 'Operations')
  assert.equal(await chat(2).inputValue(), 'Plan the weekend shift')
  await workspaces('Operations', 'Coding')
  assert.equal(await chat(2).inputValue(), 'Review a patch on a different project.')
  await click('Return to workspace')
  await page.keyboard.press('Control+Shift+Backslash')
  assert.equal(await chat(2).inputValue(), 'Review a patch on a different project.')
  assert.deepEqual(requests, [])
  assert.deepEqual(errors, [])
})

test('dropping a tab on the live Today editor moves it without replacing the draft', async (t) => {
  const relay = relayServer('pane-editor-drop', { built: true })
  const browser = await chromium.launch()
  t.after(() => relay.cleanup(browser))
  const page = await browser.newPage({ viewport: { width: 1250, height: 780 } })
  page.setDefaultTimeout(4000)
  await page.goto((await relay.start()) + '/#start')
  const message = page.getByRole('textbox', { name: 'Message Relay' })
  const text = 'Check the risks before announcing a date.'
  await message.fill(text)
  const editor = await message.elementHandle()
  await button(page, 'Open panes').click()
  await button(page, 'Split right').click()
  const pane = (n) => page.getByRole('region', { name: 'Pane ' + n, exact: true })
  const doc = (n) => pane(n).getByLabel('Document text', { exact: true })
  const tab = (n) => pane(n).getByRole('tab', { name: 'Document' })
  const chat = pane(2).getByRole('textbox', { name: 'Message', exact: true })
  await chat.fill('Other thread')
  await button(pane(2), 'Open tab').click()
  await button(pane(2), 'Document').click()
  await doc(2).fill('New schedule')
  const id = await tab(2).getAttribute('id')
  await tab(2).dragTo(message)
  await doc(1).waitFor()
  assert.equal(await tab(1).getAttribute('id'), id)
  assert.equal(await doc(1).inputValue(), 'New schedule')
  assert.equal(await chat.inputValue(), 'Other thread')
  await tab(1).dragTo(chat)
  await message.waitFor()
  assert.equal(await editor.evaluate((el) => el.isConnected), true)
  assert.equal(await message.inputValue(), text)
  assert.equal(await doc(2).inputValue(), 'New schedule')
  await page.locator('.pane-saving').waitFor({ state: 'hidden' })
  await page.reload()
  assert.equal(await message.inputValue(), text)
  assert.equal(await tab(2).getAttribute('id'), id)
  assert.equal(await doc(2).inputValue(), 'New schedule')
})

test('a detached bookmark edit updates a clean address and protects a competing unsaved address', async (t) => {
  const relay = relayServer('pane-bookmarks', { built: true })
  let context
  t.after(() => relay.cleanup(context))
  const url = await relay.start()
  context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
    viewport: { width: 970, height: 660 },
  })
  context.setDefaultTimeout(5500)
  const errors = []
  const external = []
  context.on('weberror', (event) => errors.push(event.error().message))
  await context.route('https://**', (route) => {
    external.push(route.request().url())
    return route.abort()
  })
  const page = context.pages()[0]
  await page.goto(url + '/#personal')
  await button(page, 'Open panes').click()
  const first = 'https://example.invalid/budget'
  const second = 'https://example.invalid/revenue'
  const unsaved = 'https://example.invalid/my-forecast'
  for (const [tool, title, label] of [
    ['Browser', 'Browser', 'Website URL'],
    ['Connected workspace', 'Connected app', 'App URL'],
  ]) {
    await button(page, 'Open tab').click()
    await button(page, tool).click()
    const field = (owner) => owner.getByRole('textbox', { name: label, exact: true })
    const save = async (owner, value) => {
      await field(owner).fill(value)
      await button(owner, 'Save bookmark').click()
      await button(owner, 'Bookmarked').waitFor()
      await owner.locator('.pane-saving').waitFor({ state: 'hidden' })
    }
    await save(page, first)
    await field(page).fill(unsaved)
    await field(page).fill(first)
    const opened = context.waitForEvent('page')
    await button(page, 'Pop out ' + title).click()
    const other = await opened
    await field(other).waitFor()
    assert.equal(await field(other).inputValue(), first)
    await save(other, second)
    await poll(
      async () => (await field(page).inputValue()) === second,
      'reverted address followed detached edit',
    )
    await field(page).fill(unsaved)
    await save(other, first)
    const conflict = page.getByRole('alert').filter({ hasText: first })
    await conflict.waitFor()
    assert.equal(await field(page).inputValue(), unsaved)
    assert.equal(await button(page, 'Remove bookmark').count(), 0)
    assert.equal(await button(page, 'Save bookmark').count(), 0)
    await field(page).press('Enter')
    await button(page, 'Keep editing my address').click()
    assert.equal(await field(page).inputValue(), unsaved)
    await other.reload()
    assert.equal(await field(other).inputValue(), first)
    await save(other, second)
    await button(page, 'Use saved address').click()
    assert.equal(await field(page).inputValue(), second)
    await field(page).fill(unsaved)
    await button(other, 'Remove bookmark').click()
    await button(page, 'Keep editing my address').click()
    await button(page, 'Save bookmark').click()
    await poll(
      async () => (await field(other).inputValue()) === unsaved,
      'explicit save after remote removal',
    )
    await other.close()
    await page.reload()
    assert.equal(await field(page).inputValue(), unsaved)
  }
  assert.deepEqual(errors, [])
  assert.deepEqual(external, [])
})
