import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const inputs = (page) => page.locator('.automation-fresh textarea')
const copies = (page) => page.getByRole('button', { name: /^Reopen review/ })
const open = (page) => button(page, 'Automations').click()
async function close(page, choice) {
  await button(page, 'Close automations').click()
  await button(page, choice).click()
  await page.getByRole('dialog', { name: 'Automations' }).waitFor({ state: 'hidden' })
}

async function fixture(t) {
  const relay = relayServer('review-recovery', { built: true })
  const url = await relay.start()
  const calls = []
  let context
  t.after(async () => {
    await relay.cleanup(context)
    assert.deepEqual(calls, [])
  })
  async function launch() {
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 840, height: 560 },
    })
    context.setDefaultTimeout(5000)
    await context.route('**/*', (route) => {
      const req = route.request(),
        path = new URL(req.url()).pathname
      if (
        path.endsWith('-assist') ||
        (path === '/api/desks/automations' && req.postDataJSON().action !== 'inspect')
      ) {
        calls.push(path)
        return route.abort()
      }
      return route.continue()
    })
  }
  async function visit(first = false) {
    const page = await context.newPage()
    await page.clock.setFixedTime(new Date('2028-05-04T12:15:08'))
    await page.goto(url + (first ? '/#start' : ''))
    if (first) {
      await button(page, 'Writing routine').click()
      await page.getByRole('button', { name: /^Client update/ }).click()
      await button(page, 'Create workspace').click()
    }
    await open(page)
    await inputs(page).first().waitFor()
    return page
  }
  await launch()
  return {
    a: await visit(true),
    visit,
    restart: async () => {
      await context.close()
      await relay.stop()
      assert.equal(await relay.start(), url)
      await launch()
      return visit()
    },
  }
}

test('discarding a reopened review cannot remove a peer’s unfinished work before quit', async (t) => {
  const { a, visit, restart } = await fixture(t)
  // A suspended WebKit view may not receive a storage notification before quit.
  await a.evaluate(() => window.addEventListener('storage', (e) => e.stopImmediatePropagation(), true))
  const original = 'Northern Gallery · Walnut floor restoration'
  await inputs(a).first().fill(original)
  const b = await visit()
  await copies(b).press('Enter')
  assert.equal(await inputs(b).first().inputValue(), original)
  await inputs(b).first().fill('South Gallery · new exhibition')
  await close(b, 'Discard and close')
  assert.equal(await inputs(a).first().inputValue(), original)
  const reopened = await restart()
  assert.equal(await copies(reopened).count(), 1)
  await copies(reopened).press('Enter')
  assert.equal(await inputs(reopened).first().inputValue(), original)
  await close(reopened, 'Discard and close')
  await open(reopened)
  await inputs(reopened).first().waitFor()
  assert.equal(await copies(reopened).count(), 0)
})

test('reviews saved at the same time can be distinguished and checked before opening one', async (t) => {
  const { a, visit, restart } = await fixture(t)
  const b = await visit()
  for (const [page, client] of [
    [a, 'North'],
    [b, 'South'],
  ]) {
    await inputs(page)
      .first()
      .fill('Oak Park · ' + client)
    await inputs(page)
      .nth(1)
      .fill('Internal cost notes · ' + client)
    await close(page, 'Keep for later')
  }
  const page = await restart()
  const labels = await copies(page).allInnerTexts()
  assert.equal(labels.length, 2)
  assert.equal(new Set(labels).size, 2)
  const list = page.getByRole('region', { name: 'Unfinished automation reviews' })
  assert.doesNotMatch(await list.innerText(), /Oak Park|Internal cost/)
  const rows = list.getByRole('article')
  for (const row of await rows.all()) {
    await row.locator('summary').press('Enter')
    if ((await row.innerText()).includes('Oak Park · South')) break
  }
  const target = rows.filter({ hasText: 'Oak Park · South' })
  assert.match(await target.innerText(), /Internal cost notes · South/)
  assert.match(await target.innerText(), /Client and project/)
  assert.match(await target.innerText(), /Default Codex/)
  // Focus must settle before the next key, even if the next frame is delayed.
  await copies(target).evaluate((button) => {
    const frame = window.requestAnimationFrame
    const held = []
    window.requestAnimationFrame = (fn) => held.push(fn)
    button.click()
    window.releaseFrames = () => {
      window.requestAnimationFrame = frame
      for (const callback of held) frame(callback)
    }
  })
  const instructions = page.getByRole('textbox', { name: 'Reusable instructions' })
  assert.ok(await instructions.evaluate((el) => document.activeElement === el))
  await inputs(page).first().focus()
  await page.evaluate(() => {
    window.releaseFrames()
    return new Promise((done) => requestAnimationFrame(done))
  })
  assert.ok(
    await inputs(page)
      .first()
      .evaluate((el) => document.activeElement === el),
  )
  assert.equal(await inputs(page).first().inputValue(), 'Oak Park · South')
  await close(page, 'Discard and close')
  await open(page)
  await copies(page).press('Enter')
  assert.equal(await inputs(page).first().inputValue(), 'Oak Park · North')
})
