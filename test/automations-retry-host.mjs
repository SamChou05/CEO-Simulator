// Real scheduled runs in a disposable host. The synthetic CLI intentionally
// fails the read-only handshake so no account, provider or network is used.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { loginHost } from './helpers/login-host.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const endpoint = '/api/desks/automations'
const inputs = (client) => [client, 'Three shipments', 'None', 'Ship tomorrow']

async function fill(page, selector, client) {
  const fields = page.locator(selector + ' textarea')
  for (const [index, value] of inputs(client).entries()) await fields.nth(index).fill(value)
}

async function supply(page, client) {
  await fill(page, '.automation-supply', client)
  await button(page, 'Supply fresh inputs').click()
  await page.locator('.automation-approved').getByText(client, { exact: true }).waitFor()
}

test(
  'a peer retry cannot redirect Enter or a stationary click to replacement inputs',
  { timeout: 45000 },
  async (t) => {
    const host = loginHost(t, 'interrupted-retry')
    await host.boot()
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const context = await browser.newContext()
    context.setDefaultTimeout(8500)
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === host.url ? route.continue() : route.abort(),
    )
    const left = await context.newPage()
    await left.goto(host.url + '/#start')
    await button(left, 'Writing routine').click()
    await left.getByRole('button', { name: /^Client update/ }).click()
    await button(left, 'Create workspace').click()
    await button(left, 'Automations').click()
    await fill(left, '.automation-fresh', 'Original')
    const due = new Date(Date.now() + 5000)
    const local = new Date(due.getTime() - due.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
    await left.getByLabel('Next run', { exact: true }).fill(local)
    await button(left, 'Approve weekly schedule').click()
    await left.locator('.automation-status').filter({ hasText: 'Failed' }).waitFor({ timeout: 25000 })
    await supply(left, 'Client A')
    const peer = await context.newPage()
    await peer.goto(host.url)
    await button(peer, 'Automations').click()
    await peer.locator('.automation-approved').getByText('Client A', { exact: true }).waitFor()
    const draft = left.locator('.automation-fresh textarea').first()
    await draft.fill('Unfinished plan for another client')
    const retry = button(left, 'Retry')
    const writes = []
    let offline = true
    await left.route(host.url + endpoint, (route) => {
      const body = route.request().postDataJSON()
      if (body.action !== 'inspect') writes.push(body)
      else if (offline) return route.abort()
      return route.continue()
    })
    // Simulate a sleeping window that misses the peer's retry and its failure.
    // Both visible snapshots show the same job, failed and ready for Retry.
    await retry.focus()
    await retry.hover()
    assert.ok(await retry.evaluate((el) => document.activeElement === el))
    const { x, y, width, height } = await retry.boundingBox()
    const point = [x + width / 2, y + height / 2]
    await button(peer, 'Retry').click()
    await supply(peer, 'Client B')
    offline = false
    await left.locator('.automation-approved').getByText('Client B', { exact: true }).waitFor()
    await left.keyboard.press('Enter')
    await left.waitForResponse(
      (res) => res.url() === host.url + endpoint && res.request().postDataJSON().action === 'inspect',
    )
    assert.deepEqual(writes, [])
    assert.ok(await retry.evaluate((el, [x, y]) => document.elementFromPoint(x, y) === el, point))
    await left.mouse.click(...point)
    await left.getByText(/Run history changed/).waitFor()
    assert.deepEqual(writes, [])
    // After deliberate refocus the replacement inputs can be retried normally.
    await retry.press('Enter')
    await left.locator('.automation-supply').waitFor()
    assert.deepEqual(
      writes.map((w) => w.action),
      ['retry'],
    )
    assert.equal(await draft.inputValue(), 'Unfinished plan for another client')
    assert.doesNotMatch(host.independentTrace() + host.trace(), /turn\/start/)
  },
)
