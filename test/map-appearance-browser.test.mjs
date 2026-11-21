import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { demo } from '../server/demo.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('offline map styling persists and keeps account warnings, identifiers and paused work visible', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ fonts: true, production: true })
  const project = { ...demo(), id: 'studio', demo: false, cwd: '/fixture' }
  const [atlas, nova, bolt, fern, pip] = project.workers
  const accounts = [
    { id: 'default', provider: 'codex', name: 'Default', online: true, signedIn: true },
    { id: 'work', provider: 'codex', name: 'Engineering', online: false, signedIn: true },
    { id: 'conversation', provider: 'claude', name: 'External', online: true, signedIn: true },
  ]
  nova.accountId = 'work'
  fern.name = 'Nova'
  pip.accountId = 'conversation'
  pip.provider = 'claude'
  for (const w of [atlas, nova, bolt]) {
    w.queuePaused = true
    w.run = {
      task: project.tasks.find((task) => task.worker === w.id).id,
      turn: 'run',
      settings: { model: 'gpt-5.3-codex', effort: 'high' },
    }
  }
  const snapshot = { projects: [project], accounts, online: true, signedIn: true, models: [] }
  const page = await browser.newPage({ offline: true, viewport: { width: 1480, height: 900 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(6500)
  await page.route('**/*', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/')
      return r.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><body style="margin:0"><div id="root"></div>',
      })
    if (path === '/api/state') return r.fulfill({ json: snapshot })
    if (path !== '/relay.svg') errors.push(path)
    return r.fulfill({ status: 204 })
  })
  const board = page.locator('.team-map')
  const dialog = page.getByRole('dialog', { name: 'Customize map' })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const customize = button('Customize map')
  const card = (w) => board.locator('[data-worker="' + w.id + '"] .map-card')
  const key = 'relay:map-appearance:v1'
  async function load() {
    await page.goto('https://relay.invalid/')
    await page.evaluate((initial) => {
      localStorage.setItem('relay:view', 'map')
      window.EventSource = class {
        set onmessage(fn) {
          fn({ data: JSON.stringify(initial) })
        }
        close() {}
      }
    }, snapshot)
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    await customize.waitFor()
  }
  const appearance = () =>
    board.evaluate((el) => [getComputedStyle(el).backgroundImage, getComputedStyle(el).backgroundColor])
  const routes = () =>
    page.locator('.team-map-hit').evaluateAll((rows) => rows.map((el) => el.getAttribute('d')))
  await load()
  const [dots, neutral] = await appearance()
  const original = await routes()
  assert.match(dots, /radial-gradient/)
  assert.ok(original.length)
  assert.ok(await card(atlas).locator('.model-hint').isVisible())
  await customize.press('Enter')
  await button('Exchange').click()
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 720 })
    await board
      .locator('.map-card[data-compact="' + (width < 400) + '"]')
      .first()
      .waitFor()
    assert.match(await card(nova).locator('.map-card-account').innerText(), /Offline/)
    assert.match(await card(nova).locator('.map-card-exchange').getAttribute('title'), /Nova · Fern/)
    assert.ok(
      await board.locator('.map-card').evaluateAll((cards) =>
        cards.every((card) => {
          const box = (selector) => card.querySelector(selector)?.getBoundingClientRect()
          const exchange = box('.map-card-exchange')
          const icon = box('.map-card-pause')
          const checkout = box('.map-card-checkout')
          const grip = card.parentElement.querySelector('.map-arrange-grip').getBoundingClientRect()
          return (
            exchange &&
            exchange.bottom <= box('.map-card-head').top + 1 &&
            exchange.top >= grip.bottom - 1 &&
            (!icon || icon.left >= exchange.right - 1) &&
            checkout.bottom <= card.getBoundingClientRect().bottom &&
            card.scrollWidth <= card.clientWidth + 1
          )
        }),
      ),
      'receipts fit with model, account, checkout and pause at ' + width,
    )
  }
  await page.setViewportSize({ width: 1480, height: 900 })
  await button('Agent').click()
  await button('Grid').click()
  await button('Mint canvas').click()
  const [lines, mint] = await appearance()
  assert.match(lines, /linear-gradient/)
  assert.notEqual(mint, neutral)
  const fits = () =>
    board.locator('.map-card-focus').evaluateAll((rows) =>
      rows.every((card) => {
        const box = (selector) => card.querySelector(selector).getBoundingClientRect()
        const name = box('.map-card-head')
        const title = box('.map-card-task')
        const pause = card.querySelector('.map-card-pause')?.getBoundingClientRect()
        return (
          name.bottom <= title.top + 1 &&
          (!pause || (pause.left >= title.right - 1 && pause.top >= name.bottom - 1)) &&
          card.scrollHeight <= card.clientHeight + 1 &&
          card.scrollWidth <= card.clientWidth + 1
        )
      }),
    )
  assert.ok(await fits())
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.map-card[data-compact=true]').first().waitFor()
  assert.ok(await fits(), 'agent names, tasks and pause indicators fit the compact cards')
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
  for (const label of ['Avatars', 'Model and reasoning', 'Account names', 'Branch and checkout'])
    await dialog.getByRole('switch', { name: label }).uncheck()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.ok(await customize.evaluate((el) => document.activeElement === el))
  assert.equal(
    await card(atlas).locator('canvas,.model-hint,.map-card-account,.map-card-checkout').count(),
    0,
  )
  assert.ok(await card(atlas).locator('.map-card-chat').isVisible())
  assert.match(await card(nova).locator('.map-card-account').innerText(), /Offline/)
  assert.equal(await board.locator('.map-card-id').count(), 2)
  assert.match(await card(pip).locator('.map-card-checkout').innerText(), /Text only/)
  assert.match(await card(bolt).locator('.map-card-state').innerText(), /Needs you/)
  assert.match(
    await card(atlas).locator('.map-card-focus').getAttribute('aria-description'),
    /Queue paused.*gpt-5.3-codex/,
  )
  assert.ok(await fits())
  await page.setViewportSize({ width: 1480, height: 900 })
  await load()
  assert.deepEqual(await appearance(), [lines, mint])
  assert.deepEqual(await routes(), original)
  assert.equal(await card(atlas).getAttribute('data-heading'), 'agent')
  await customize.click()
  await button('Role').click()
  await button('Plain').click()
  assert.equal(await card(atlas).locator('.map-card-task').innerText(), 'Team lead')
  assert.match(await card(atlas).locator('.map-card-focus').getAttribute('title'), /Coordinate auth rollout/)
  assert.equal((await appearance())[0], 'none')
  await button('Reset style').click()
  await button('Done').click()
  assert.deepEqual(await appearance(), [dots, neutral])
  assert.equal(await card(atlas).locator('.map-card-task').innerText(), 'Coordinate auth rollout')
  assert.ok(await card(atlas).locator('canvas').isVisible())
  await page.evaluate((key) => localStorage.setItem(key, '{"tone":"bad"}'), key)
  await load()
  assert.deepEqual(await appearance(), [dots, neutral])
  assert.deepEqual(errors, [])
})
