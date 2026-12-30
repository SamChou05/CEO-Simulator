import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'
import { walkthrough } from './helpers/linked-walkthrough.mjs'

test('linked views share records, protect other windows and undo selected changes after restart', () =>
  walkthrough())

test('same-name plans keep distinct picker and workspace labels through filtering, imports and restart', async (t) => {
  const relay = relayServer('linked-labels', { built: true })
  const url = await relay.start()
  let context
  const errors = []
  t.after(async () => {
    await relay.cleanup(context)
    assert.deepEqual(errors, [])
  })
  let page
  const button = (name) => page.getByRole('button', { name, exact: true })
  const picker = () => page.getByRole('combobox', { name: 'Open linked workspace' })
  const labels = () =>
    picker()
      .locator('option:enabled')
      .evaluateAll((options) => options.map((option) => [option.value, option.label]))
  const workspace = () => page.locator('dialog.linked-workspace[open]')
  const notes = () => page.getByRole('textbox', { name: 'Notes', exact: true })
  async function launch() {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 840, height: 560 },
      env: relay.env,
    })
    context.setDefaultTimeout(6000)
    context.on('weberror', (e) => errors.push(e.error().message))
    await context.route('**/*', (route) => {
      const target = new URL(route.request().url())
      if (target.origin === url && !target.pathname.includes('assist')) return route.continue()
      errors.push(target.pathname)
      return route.abort()
    })
    page = context.pages()[0]
    await page.goto(url + '/#start')
    await button('Import a plan').waitFor()
  }
  const name = 'Friday event plan'
  const first = '90000000-aaaa-4555-aaaa-ffffffffffff'
  const second = 'e0000000-aaaa-4555-aaaa-ffffffffffff'
  const third = '10000000-aaaa-4555-aaaa-ffffffffffff'
  async function create(id, client, title = name) {
    await button('Import a plan').click()
    await page.getByLabel('Choose plan files').setInputFiles({
      name: 'Private stock.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('title,body\nConfirm delivery,' + client + ' private stock count'),
    })
    await page.getByText('Import preview', { exact: true }).waitFor()
    await page.getByRole('textbox', { name: 'Workspace name' }).fill(title)
    // Control only the project's UUID to force insertion order and a short-code collision.
    await page.evaluate((id) => {
      const original = crypto.randomUUID
      crypto.randomUUID = () => {
        crypto.randomUUID = original
        return id
      }
    }, id)
    await button('Create workspace').click()
    const heading = await workspace().locator('h1').innerText()
    if (client) {
      await button('Open Confirm delivery').press('Enter')
      assert.equal(await notes().inputValue(), client + ' private stock count')
      await notes().fill(client + ' unfinished edit')
      await page.getByText('Draft on this device', { exact: true }).waitFor()
      await button('Close record').press('Enter')
    }
    await workspace().getByRole('button', { name: 'Today' }).press('Enter')
    await picker().waitFor()
    return heading
  }
  await launch()
  assert.equal(await create(first, 'Harbour'), name)
  assert.deepEqual(await labels(), [[first, name]])
  const secondHeading = await create(second, 'Hilltop')
  const pair = await labels()
  const [a, b] = pair.map(([, label]) => label)
  assert.equal(secondHeading, b)
  assert.notEqual(a, b)
  for (const label of [a, b]) assert.match(label, /^[A-Z0-9]{4} · Friday event plan$/)
  await create(third, '')
  const single = '70000000-aaaa-4555-aaaa-ffffffffffff'
  await create(single, '', 'April')
  const before = await labels()
  assert.deepEqual(
    before.map(([id]) => id),
    [single, third, first, second],
  )
  assert.equal(before[0][1], 'April')
  assert.deepEqual(before.slice(2), pair)
  await context.close()
  await relay.stop()
  await relay.start()
  await launch()
  assert.deepEqual(await labels(), before)
  assert.doesNotMatch(await picker().ariaSnapshot(), /private|Harbour|Hilltop|delivery|unfinished/i)
  for (const [label, client] of [
    [a, 'Harbour'],
    [b, 'Hilltop'],
  ]) {
    await picker().press(label[0].toLowerCase())
    const dialog = page.getByRole('dialog', { name: label, exact: true })
    await dialog.waitFor()
    await button('Updates').press('Enter')
    await dialog.getByText('No matching records in this view.').waitFor()
    assert.equal(await dialog.locator('h1').innerText(), label)
    await dialog.locator('.lk-edits button').press('Enter')
    assert.equal(await notes().inputValue(), client + ' unfinished edit')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await picker().waitFor()
  }
  // Exactly 36^4 less than the first UUID. Both short codes must extend.
  const clash = '90000000-aaaa-4555-aaaa-ffffffe65eff'
  await create(clash, '')
  const after = new Map(await labels())
  assert.equal(new Set(after.values()).size, after.size)
  assert.equal(after.get(second), b)
  assert.ok(![...after.values()].includes(a))
  // Using an existing label as a literal import name cannot steal it either.
  const literal = '20000000-aaaa-4555-aaaa-ffffffffffff'
  assert.notEqual(await create(literal, '', b), b)
  assert.equal(new Map(await labels()).get(second), b)
  await picker().selectOption({ label: after.get(first) })
  await workspace().locator('.lk-edits button').press('Enter')
  assert.equal(await notes().inputValue(), 'Harbour unfinished edit')
})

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
