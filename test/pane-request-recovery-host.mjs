import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { button } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

test('unfinished pane requests survive storage failure and another window switching projects without sharing text', async (t) => {
  const relay = relayServer('pane-requests', { built: true })
  const browser = await chromium.launch()
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  const context = await browser.newContext({ viewport: { width: 1024, height: 640 } })
  context.setDefaultTimeout(5000)
  const calls = []
  context.on('request', (r) => {
    if (r.url().includes('assist')) calls.push(r.url())
  })
  const page = await context.newPage()
  const other = await context.newPage()
  const dialog = page.getByRole('dialog', { name: 'Ask across panes' })
  const question = dialog.getByRole('textbox', { name: 'Ask across panes' })
  const click = (name) => button(page, name).click()
  const canQuit = () =>
    page.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
  const backups = () =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .filter((k) => k.startsWith('relay:pane-request:'))
        .map((k) => localStorage.getItem(k)),
    )
  await page.goto(url + '/#personal')
  await click('Open panes')
  await click('Ask across panes')
  const draft = 'Compare these findings with https://example.org/notes and prepare the update.'
  for (const sensitive of [
    'The password is EXAMPLE_ONLY',
    'passphrase: sample-only',
    'The access token is EXAMPLE_ONLY',
  ]) {
    await question.fill(sensitive)
    await dialog.getByText(/Remove credentials/).waitFor()
    assert.equal(await button(dialog, 'Ask Relay').isDisabled(), true)
    assert.deepEqual(await backups(), [])
  }
  await question.fill('Compare these findings')
  await question.fill(draft)
  await dialog.getByRole('checkbox', { name: 'All panes' }).check()
  assert.equal(await canQuit(), false)
  assert.deepEqual(await backups(), [])
  await page.keyboard.press('Escape')
  assert.equal(await dialog.isVisible(), true, 'Escape cannot silently drop a memory-only request')
  assert.equal(await question.inputValue(), draft)
  await click('Keep editing')
  await other.goto(url + '/#personal')
  await button(other, 'New project').click()
  await other.getByLabel('Project name').fill('Separate customer')
  await button(other, 'Create project').click()
  await other.getByRole('textbox', { name: 'Message', exact: true }).waitFor()
  await page.bringToFront()
  await dialog.getByText(/active project changed/).waitFor()
  assert.equal(await question.inputValue(), draft)
  assert.equal(await canQuit(), false)
  assert.equal(await dialog.getByRole('checkbox', { name: 'All panes' }).isChecked(), false)
  assert.equal(await button(dialog, 'Ask Relay').isDisabled(), true)
  await page.evaluate(() => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('relay:pane-request:')) throw new DOMException('Full', 'QuotaExceededError')
      return set.call(this, key, value)
    }
    window.restoreStorage = () => {
      Storage.prototype.setItem = set
    }
  })
  const safe = 'Compare these findings and prepare the update.'
  await question.fill(safe)
  assert.equal(await canQuit(), false)
  await dialog.getByText(/Storage is unavailable/).waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await question.inputValue(), safe)
  await page.evaluate(() => window.restoreStorage())
  await click('Retry save')
  assert.equal(await canQuit(), true)
  assert.deepEqual(await backups(), [safe])
  await click('Close pane review')
  await click('Ask across panes')
  assert.equal(await question.inputValue(), '')
  assert.equal(await dialog.getByText(/Unfinished requests/).count(), 0)
  await click('Close pane review')
  await button(page.getByRole('navigation', { name: 'Projects' }), 'Main').click()
  await page.locator('[data-workspace-slot]').waitFor()
  await page.reload()
  await click('Ask across panes')
  await page.getByText('Unfinished requests (1)').click()
  await click('Resume request')
  await button(dialog, 'Resume request').waitFor({ state: 'hidden' })
  assert.equal(await question.inputValue(), safe)
  await question.fill('')
  assert.deepEqual(await backups(), [])
  await click('Close pane review')
  await click('Ask across panes')
  await question.fill(draft)
  await click('Close pane review')
  await click('Discard and close')
  assert.equal(await canQuit(), true)
  assert.deepEqual(await backups(), [])
  assert.deepEqual(calls, [])
})

async function requestWindows(t) {
  const relay = relayServer('pane-request-owners', { built: true })
  const browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 840, height: 560 } })
  const sent = []
  context.setDefaultTimeout(7000)
  context.on('request', (r) => {
    if (r.url().includes('assist')) sent.push(r.url())
  })
  t.after(async () => {
    await relay.cleanup(browser)
    assert.deepEqual(sent, [])
  })
  const url = await relay.start()
  async function open(first = false) {
    const page = await context.newPage()
    await page.goto(url + '/#personal')
    if (first) await button(page, 'Open panes').click()
    const ask = () => button(page, 'Ask across panes').click()
    await ask()
    const box = page.getByRole('dialog', { name: 'Ask across panes' })
    const input = box.getByRole('textbox', { name: 'Ask across panes' })
    await input.waitFor()
    const close = () => button(box, 'Close pane review').click()
    return { page, box, input, ask, close }
  }
  return open
}

const firstText = 'Summarize the shipping plan for Willow.'
const secondText = 'List decisions still needed for Bay.'
test('a different window cannot remove a live pane request, including after resuming it', async (t) => {
  const open = await requestWindows(t)
  const a = await open(true)
  await a.input.fill(firstText)
  const b = await open()
  await b.input.fill(secondText)
  await b.close()
  await b.ask()
  await b.box.getByText(/Unfinished requests/).click()
  await b.box.getByText(secondText, { exact: true }).waitFor()
  assert.equal(await b.box.getByText(firstText, { exact: true }).count(), 0)
  await a.close()
  await b.close()
  await b.ask()
  await b.box.getByText('Unfinished requests (2)').click()
  await button(b.box.getByText(firstText, { exact: true }).locator('..'), 'Resume request').click()
  await b.page.waitForFunction(
    (text) => document.querySelector('.pane-review textarea')?.value === text,
    firstText,
  )
  await a.ask()
  await a.box.getByText(/Unfinished requests/).click()
  await a.box.getByText(secondText, { exact: true }).waitFor()
  assert.equal(await a.box.getByText(firstText, { exact: true }).count(), 0)
  await button(a.box, 'Discard request').click()
  await a.box.getByText(/Unfinished requests/).waitFor({ state: 'hidden' })
  await b.page.reload()
  await b.ask()
  await b.box.getByText('Unfinished requests (1)').click()
  await b.box.getByText(firstText, { exact: true }).waitFor()
})

test('resuming a request clears any pane selection prepared for another prompt', async (t) => {
  const open = await requestWindows(t)
  const a = await open(true)
  await a.input.fill(firstText)
  await a.close()
  await a.ask()
  const all = a.box.getByRole('checkbox', { name: 'All panes' })
  await all.check()
  await a.box.getByText('Unfinished requests (1)').click()
  await button(a.box, 'Resume request').click()
  await a.page.waitForFunction(
    (text) => document.querySelector('.pane-review textarea')?.value === text,
    firstText,
  )
  assert.equal(await all.isChecked(), false)
  assert.ok(await button(a.box, 'Ask Relay').isDisabled())
  assert.ok(await a.input.evaluate((el) => el === document.activeElement))
})

test('a stale resume action cannot revive a request discarded elsewhere even without a notification', async (t) => {
  const open = await requestWindows(t)
  const a = await open(true)
  await a.input.fill(firstText)
  await a.close()
  await a.ask()
  await a.box.getByText('Unfinished requests (1)').click()
  // A delayed storage event must not make the stale DOM an authority.
  await a.page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.startsWith('relay:pane-request:'))
    localStorage.removeItem(key)
  })
  await button(a.box, 'Resume request').click()
  assert.equal(await a.input.inputValue(), '')
  await a.box.getByText(/changed or is open in another window/).waitFor()
  assert.equal(
    await a.page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('relay:pane-request:'))),
    false,
  )
})

test('competing windows can resume a saved request only once', async (t) => {
  const open = await requestWindows(t)
  const a = await open(true)
  await a.input.fill(firstText)
  await a.close()
  const b = await open()
  await a.ask()
  const pages = [a, b]
  for (const { box } of pages) await box.getByText('Unfinished requests (1)').click()
  // Keep both lists on the same snapshot while two users click Resume.
  await Promise.all(pages.map(({ box }) => button(box, 'Resume request').evaluate((el) => el.click())))
  await Promise.all(pages.map(({ box }) => box.getByText(/Unfinished requests/).waitFor({ state: 'hidden' })))
  assert.deepEqual((await Promise.all(pages.map(({ input }) => input.inputValue()))).sort(), ['', firstText])
  const copies = await a.page.evaluate(() =>
    Object.keys(localStorage).filter((k) => k.startsWith('relay:pane-request:')),
  )
  assert.equal(copies.length, 1)
})

test('discarding an unsaved revision preserves the prior pane request on disk', async (t) => {
  const open = await requestWindows(t)
  const a = await open(true)
  await a.input.fill(firstText)
  await a.page.evaluate(() => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, text) {
      if (key.startsWith('relay:pane-request:')) throw new DOMException('Full', 'QuotaExceededError')
      return original.call(this, key, text)
    }
  })
  await a.input.fill(secondText)
  await a.box.getByText(/Storage is unavailable/).waitFor()
  await a.close()
  await button(a.box, 'Discard and close').click()
  await a.page.reload()
  await a.ask()
  await a.box.getByText('Unfinished requests (1)').click()
  await a.box.getByText(firstText, { exact: true }).waitFor()
  assert.equal(await a.box.getByText(secondText, { exact: true }).count(), 0)
})

test('a missing pane request backup blocks close and quit until it is saved again', async (t) => {
  const open = await requestWindows(t)
  const a = await open(true)
  await a.input.fill(firstText)
  const b = await open()
  const canQuit = () =>
    a.page.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
  assert.equal(await canQuit(), true)
  const removeBackup = (page) =>
    page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('relay:pane-request:'))
      localStorage.removeItem(key)
    })
  // Simulate loss of the saved copy while the editor is still open.
  await removeBackup(b.page)
  const retry = button(a.box, 'Retry save')
  await retry.waitFor()
  assert.equal(await canQuit(), false)
  await a.close()
  await button(a.box, 'Keep editing').click()
  assert.equal(await a.input.inputValue(), firstText)
  await retry.click()
  assert.equal(await canQuit(), true)
  // A same-window deletion emits no storage event. Check again at quit.
  await removeBackup(a.page)
  assert.equal(await canQuit(), false)
  await retry.click()
  assert.equal(await canQuit(), true)
  await a.page.reload()
  await a.ask()
  await a.box.getByText('Unfinished requests (1)').click()
  await a.box.getByText(firstText, { exact: true }).waitFor()
})
