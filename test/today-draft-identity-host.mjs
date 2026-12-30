// Production Today with two real windows and local drafts. No generation or provider calls.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const field = (root, name) => root.getByRole('textbox', { name, exact: true })
const request = (page) => field(page, 'Describe your workspace')
const client = (name) => 'Regional installation program · Client ' + name
const title = 'Workspace request'
const west = client('West')
const east = client('East')
const saved = (page) =>
  page
    .getByRole('region', { name: 'Saved designer drafts' })
    .getByText('Saved on this device', { exact: true })
    .waitFor()

test('same-title client requests stay identifiable across new arrivals and removals', async (t) => {
  const relay = relayServer('draft-identity', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch({ env: relay.env })
  const context = await browser.newContext({ viewport: { width: 840, height: 560 } })
  context.setDefaultTimeout(8000)
  const errors = []
  context.on('page', (page) => page.on('pageerror', (e) => errors.push(e.message)))
  await context.route('**/*', (route) => {
    const u = new URL(route.request().url())
    if (u.origin === url && !u.pathname.endsWith('-assist') && u.pathname !== '/api/workspace-design')
      return route.continue()
    errors.push(u.pathname)
    return route.abort()
  })
  async function today() {
    const page = await context.newPage()
    await page.goto(url + '/#start')
    await field(page, 'Message Relay').waitFor()
    return page
  }
  const page = await today()
  for (const clientName of [east, west]) {
    await button(page, 'New workspace').click()
    await field(page, 'Workspace name').fill(clientName)
    await button(page, 'Create').click()
    await button(page, 'Full workspace').click()
    await request(page).fill('Private request for ' + clientName)
    await saved(page)
    await button(page, 'Today').click()
  }
  const recent = page.getByRole('region', { name: 'Continue working' })
  const draft = (name) => button(recent, 'Unsent · ' + title + ' · ' + name)
  await draft(west).waitFor()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await t.test('keyboard users see which client each draft belongs to', async () => {
    for (const width of [390, 840]) {
      await page.setViewportSize({ width, height: 560 })
      await button(recent, 'All drafts').focus()
      for (const name of [west, east]) {
        await page.keyboard.press('Tab')
        assert.ok(
          await draft(name).evaluate((el) => {
            const label = el.querySelector('.continue-workspace')
            const range = document.createRange()
            const text = label.lastChild
            range.selectNodeContents(text)
            range.setStart(text, text.length - 4)
            const last = range.getBoundingClientRect()
            const box = label.getBoundingClientRect()
            return (
              el === document.activeElement &&
              el.scrollWidth <= el.clientWidth &&
              last.left >= box.left - 1 &&
              last.right <= box.right + 1 &&
              last.bottom <= box.bottom + 1
            )
          }),
          'Expected visible client ending for ' + name,
        )
      }
    }
  })
  const peer = await today()
  await button(peer, east).click()
  await button(peer, 'Full workspace').click()
  await button(recent, 'All drafts').press('Enter')
  const modal = page.getByRole('dialog', { name: 'Drafts' })
  const search = modal.getByRole('combobox', { name: 'Search drafts' })
  const options = modal.getByRole('option')
  const active = () => search.getAttribute('aria-activedescendant')
  const focused = () => search.evaluate((el) => el === document.activeElement)
  await search.fill(title)
  const chosen = await active()
  assert.equal(chosen, await options.filter({ hasText: west }).getAttribute('id'))
  await request(peer).fill('New private request')
  await saved(peer)
  await options.nth(2).waitFor()
  assert.match(await options.first().innerText(), /Client East/)
  assert.equal(await active(), chosen)
  assert.ok(await focused())
  await search.press('Enter')
  await request(page).and(page.locator(':focus')).waitFor()
  assert.equal(await request(page).inputValue(), 'Private request for ' + west)
  await button(page, 'Today').click()

  // The first of two same-title drafts for East disappears while the list is open.
  await button(recent, 'All drafts').press('Enter')
  await search.fill(east)
  await options.nth(1).waitFor()
  const remaining = await options.nth(1).getAttribute('id')
  await request(peer).fill('')
  await options.nth(1).waitFor({ state: 'detached' })
  assert.equal(await options.first().getAttribute('id'), remaining)
  assert.equal(await active(), null)
  await modal
    .getByRole('status')
    .filter({ hasText: /Selection no longer available/ })
    .waitFor()
  await search.press('Enter')
  assert.ok(await focused())
  await search.press('ArrowDown')
  assert.equal(await active(), remaining)
  assert.ok(await focused())
  await search.press('Enter')
  await request(page).and(page.locator(':focus')).waitFor()
  assert.equal(await request(page).inputValue(), 'Private request for ' + east)
  assert.deepEqual(errors, [])
})
