import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'
import { walkthrough } from './helpers/linked-walkthrough.mjs'

test('linked views share records, protect other windows and undo selected changes after restart', () =>
  walkthrough())

test('launch import surfaces failed saves, draft recovery and stale undo on a short laptop screen', async (t) => {
  const relay = relayServer('launch-recovery', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 900, height: 620 } })
  context.setDefaultTimeout(7000)
  await context.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(url + '/')
      ? route.continue()
      : route.abort(),
  )
  const page = await context.newPage()
  const button = (name, p = page) => p.getByRole('button', { name, exact: true })
  const notes = (p = page) => p.getByRole('textbox', { name: 'Notes', exact: true })
  const checkVisible = async (locator) => {
    await locator.waitFor()
    assert.equal(
      await locator.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect()
        return element.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      }),
      true,
    )
  }
  await page.goto(url + '/#start')
  await button('Import a plan').click()
  const rows = Array.from({ length: 98 }, (_, i) => 'item' + i + ',Task ' + i + ',Proofs')
  await page.getByLabel('Choose plan files').setInputFiles([
    { name: 'Launch.csv', mimeType: 'text/csv', buffer: Buffer.from(['id,title,notes', ...rows].join('\n')) },
    {
      name: 'Memo.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Update: Check-in\nLinks: item0\n\nOriginal'),
    },
  ])
  await page.locator('.linked-import summary').last().click()
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      if (this.transaction.db.name === 'relay-linked' && this.name === 'projects') {
        IDBObjectStore.prototype.add = add
        throw new DOMException('Full', 'QuotaExceededError')
      }
      return add.apply(this, args)
    }
  })
  await button('Create workspace').click()
  await checkVisible(page.locator('.linked-import [role=alert]'))
  await checkVisible(button('Create workspace'))
  await page.keyboard.press('Enter')
  const last = button('Open Check-in')
  await last.click()
  assert.equal(await page.locator('.lk-item').count(), 99)
  await notes().fill('Keep this draft')
  await button('Task 0').click()
  await button('Check-in').click()
  assert.equal(await notes().inputValue(), 'Original')
  const resume = page.getByRole('button', { name: /^Resume draft/ })
  await resume.click()
  assert.equal(await notes().inputValue(), 'Keep this draft')
  await notes().fill('Saved copy')
  await button('Save changes').click()
  await checkVisible(page.getByText('Record saved.', { exact: true }))
  await button('Undo last change').click()
  await checkVisible(button('Confirm undo'))
  assert.equal(await button('Cancel').evaluate((n) => n === document.activeElement), true)
  await button('Cancel').click()

  await last.click()
  await notes().fill('Different wording')
  await notes().fill('Saved copy')
  await page.getByText(/draft matches the saved record/).waitFor()
  await page.keyboard.press('Escape')
  await button('Undo last change').click()
  await button('Confirm undo').click()
  await checkVisible(page.getByText(/Undo is blocked by an unfinished draft/))
  await page.locator('.lk-canvas .lk-edits button').click()
  await button('Discard draft').click()
  await button('Discard changes').click()

  const second = await context.newPage()
  await second.goto(url + '/#start')
  await second.getByRole('combobox', { name: 'Open linked workspace' }).selectOption({ label: 'Launch' })
  for (const value of ['Intermediate copy', 'Saved copy']) {
    await button('Open Check-in', second).click()
    await notes(second).fill(value)
    await button('Save changes', second).click()
    await second.locator('.linked-record').waitFor({ state: 'hidden' })
  }
  await checkVisible(page.getByText(/workspace changed after you opened Undo/))
  assert.equal(await button('Confirm undo').count(), 0)
  await last.click()
  assert.equal(await notes().inputValue(), 'Saved copy')
})
