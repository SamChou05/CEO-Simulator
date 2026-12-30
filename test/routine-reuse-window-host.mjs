import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const field = (root, name) => root.getByRole('textbox', { name, exact: true })
const client = 'Client and project'
const title = 'June delivery'
const corrected = 'Maple North · ' + 'Customer corrected the shipping address. '.repeat(12)

// Exhaust just this tab's session quota. The shared device backup can still commit.
async function fillSession(page) {
  await page.evaluate(() => {
    let i = 0
    for (const size of [128 * 1024, 4096, 128]) {
      const value = 'x'.repeat(size)
      for (let n = 0; n < 100; n++) {
        try {
          sessionStorage.setItem('fixture:' + i++, value)
        } catch (error) {
          if (error.name !== 'QuotaExceededError') throw error
          break
        }
      }
    }
  })
}

test('reloading after a failed session write cannot revive a superseded client from a reused entry', async (t) => {
  const relay = relayServer('reuse-window', { built: true })
  const url = await relay.start()
  const browser = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
    env: relay.env,
    viewport: { width: 940, height: 650 },
  })
  const errors = []
  t.after(async () => {
    await relay.cleanup(browser)
    assert.deepEqual(errors, [])
  })
  browser.setDefaultTimeout(6000)
  browser.on('weberror', (event) => errors.push(event.error().message))
  await browser.route('**/*', (route) => {
    const request = new URL(route.request().url())
    if (request.origin === url && !request.pathname.endsWith('-assist')) return route.continue()
    errors.push(request.pathname)
    return route.abort()
  })
  const page = browser.pages()[0]
  await page.goto(url + '/#start')
  await button(page, 'Writing routine').click()
  await button(page, /^Client update/).click()
  await button(page, 'Create workspace').click()
  await field(page, client).fill('Maple South')
  await field(page, 'Progress this week').fill('Old private figures')
  await field(page, 'Entry title').fill('May delivery')
  await field(page, 'Output').fill('May summary')
  await button(page, 'Save entry').click()
  await button(page, 'Start next entry from May delivery').click()
  const start = page.getByRole('dialog', { name: 'Start next entry' })
  await start.getByRole('checkbox', { name: 'Reuse ' + client }).check()
  await button(start, 'Start draft').click()
  await start.waitFor({ state: 'hidden' })
  await field(page, 'Entry title').fill(title)
  assert.equal(await field(page, client).inputValue(), 'Maple South')
  assert.equal(await field(page, 'Progress this week').inputValue(), '')

  const peer = await browser.newPage()
  await peer.goto(url)
  await field(peer, client).fill('Orchid')
  await field(peer, 'Entry title').fill('Orchid draft')
  await fillSession(page)
  await field(page, client).fill(corrected)
  await page.getByText(/If you reload, reopen your draft/).waitFor()
  await page.reload()
  assert.equal(await field(page, client).inputValue(), '')
  await button(page, 'Review draft: ' + title).click()
  const review = page.getByRole('dialog', { name: 'Review browser draft' })
  assert.equal(await field(review, client).inputValue(), corrected)
  await button(review, 'Reopen draft').click()
  assert.equal(await field(page, client).inputValue(), corrected)
  assert.equal(await field(page, 'Progress this week').inputValue(), '')
  assert.equal(await field(peer, client).inputValue(), 'Orchid')
  assert.equal(await button(page, 'Review draft: Orchid draft').count(), 1)
  assert.equal(await button(page, /Review draft: June delivery/).count(), 0)

  await field(page, 'Output').fill('New delivery instructions')
  const save = page.waitForRequest(
    (request) =>
      request.url() === url + '/api/desks/routines' &&
      request.method() === 'POST' &&
      request.postDataJSON().action === 'save',
  )
  await button(page, 'Save entry').click()
  await button(page, 'Open ' + title).waitFor()
  assert.deepEqual((await save).postDataJSON().entry.inputs, [corrected, '', '', ''])
  await button(page, 'Open May delivery').click()
  assert.equal(await field(page, client).inputValue(), 'Maple South')
  assert.equal(await field(peer, client).inputValue(), 'Orchid')
})
