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
