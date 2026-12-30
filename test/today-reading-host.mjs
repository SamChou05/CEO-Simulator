// Production Today and local storage. Hold simulated replies to exercise reading during a request.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

test('Today opens long answers at the start and respects readers who scroll back while waiting', async (t) => {
  const relay = relayServer('today-reading', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch({ env: relay.env })
  const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  let next = Promise.withResolvers()
  await page.route('**/api/desks/routine-assist', (route) => next.resolve(route))
  await page.goto(url + '/#start')
  const box = page.getByRole('textbox', { name: 'Message Relay' })
  const stage = page.locator('.desk-stage:visible').filter({ has: box })
  const answers = page.locator('.relay-answer')
  async function send(prompt) {
    await box.fill(prompt)
    await box.press('Enter')
    await page.getByRole('button', { name: 'Stop response' }).waitFor()
    const route = await next.promise
    next = Promise.withResolvers()
    return async (text) => {
      await route.fulfill({
        json: { result: { kind: 'answer', text, name: '', instructions: '', fields: [] } },
      })
      await page.getByRole('button', { name: 'Send message' }).waitFor()
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      )
    }
  }
  const visible = (target) =>
    target.evaluate((el) => {
      const { left, width, top, bottom } = el.getBoundingClientRect()
      return [top + 2, bottom - 2].every((y) => el.contains(document.elementFromPoint(left + width / 2, y)))
    })
  const plan = Array.from(
    { length: 16 },
    (_, i) =>
      '**Week ' +
      (i + 1) +
      '**\n\nSurvey the site and obtain permits for the community garden. Arrange a visit with the local coordinator.',
  ).join('\n\n')
  const first = answers.first().getByRole('heading')
  const garden = await send('Plan the Rose Street garden.')
  await garden('## Garden plan\n\n' + plan)
  await t.test('the first line is visible above the sticky message box', async () => {
    assert.ok(await visible(first))
    assert.ok(await visible(box))
  })
  await page.setViewportSize({ width: 1240, height: 800 })
  const deliver = await send('What should the volunteer coordinator do?')
  await stage.evaluate((el) => {
    el.scrollTop = 0
  })
  const before = await first.boundingBox()
  assert.ok(await visible(first))
  await deliver('## Volunteer plan\n\n' + plan)
  await t.test('the second answer leaves the earlier passage in place', async () => {
    assert.deepEqual(await first.boundingBox(), before)
  })
  const step = await send('Give me just the first step.')
  await step('Call the site manager.')
  assert.ok(await visible(answers.last().getByRole('button', { name: 'Edit draft' })))
  await relay.restart(page)
  await page.getByRole('button', { name: 'Personal workspaces' }).click()
  const search = page.getByRole('combobox', { name: 'Search chats' })
  for (const [query, target] of [
    ['Garden plan', first],
    ['Rose Street', page.locator('.relay-message').first()],
    ['Week 12', answers.nth(1).getByText('Week 12', { exact: true })],
  ]) {
    await page.getByRole('button', { name: 'Search chats' }).click()
    await search.fill(query)
    await search.press('Enter')
    await search.waitFor({ state: 'hidden' })
    assert.ok(await visible(target), query + ' should be readable immediately')
    assert.ok(await box.evaluate((el) => document.activeElement === el))
    assert.equal(await page.evaluate(() => [...CSS.highlights.get('today-match')][0].toString()), query)
  }
  assert.deepEqual(errors, [])
})
