// Run with node test/keyboard.mjs or --built for an existing production bundle.
// The terminal socket is intercepted. No shell, real project or model is needed.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const relay = relayServer('keys', { database: ':memory:', provider: 'offline' })
const errors = []
let browser, page

async function start() {
  const url = await relay.start()
  browser = await chromium.launch()
  page = await browser.newPage({ viewport: { width: 1366, height: 810 } })
  page.setDefaultTimeout(5000)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    window.EventSource = class extends EventSource {
      constructor(...args) {
        super(...args)
        window.publishFixture = (snapshot) =>
          this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(snapshot) }))
      }
    }
  })
  await page.routeWebSocket(/\/api\/terminal\?/, (socket) => {
    const send = (data) => socket.send(JSON.stringify(data))
    socket.onMessage((data) => {
      const packet = JSON.parse(data)
      if (packet.type === 'attach') send({ type: 'attached', id: packet.id, buffer: 'Test prompt' })
      if (packet.type === 'start') errors.push('Unexpected shell start')
    })
    send({ type: 'catalog', cwd: '/fixture', actions: [], warnings: [] })
    send({ type: 'sessions', items: [{ id: 'fixture', title: 'Test session' }] })
  })
  await page.goto(url)
  await button('Project tools').waitFor()
}

const dialog = (name) => page.getByRole('dialog', { name, exact: true })
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const press = (key) => page.keyboard.press(key)
async function focused(locator) {
  await locator.waitFor()
  assert.equal(
    await locator.evaluate((el) => el === document.activeElement),
    true,
    'Expected focus on ' +
      locator +
      ', got ' +
      (await page.evaluate(() => document.activeElement.outerHTML.slice(0, 150))),
  )
}

async function launcher() {
  const tools = button('Project tools')
  await tools.press('Enter')
  const selector = dialog('Project tools').getByLabel('Tools for project')
  await focused(selector)
  assert.equal(await page.locator('main').evaluate((el) => el.inert), true)
  await press('Shift+Tab')
  await focused(button('Project brief', dialog('Project tools')))
  await press('Tab')
  await focused(selector)
  await press('Tab')
  await focused(button('Close project tools'))
  await press('Enter')
  await focused(tools)
  await press('Control+k')
  const search = dialog('Quick search').getByRole('combobox')
  await focused(search)
  await press('Shift+Tab')
  await focused(button('Settings', dialog('Quick search')))
  await press('Tab')
  await focused(search)
  await button('Commands').focus()
  await press('Tab')
  await focused(button('Settings', dialog('Quick search')))
  await press('Tab')
  await press('ArrowDown')
  await page.getByRole('option', { selected: true, name: /^Add agent/ }).waitFor()
  await focused(search)
  await press('Enter')
  await focused(dialog('Add agent').getByLabel('Agent name'))
  await press('Escape')
  await focused(tools)
}

async function thread() {
  const trigger = page.locator('.agent-main').filter({ hasText: 'Nova' })
  await trigger.press('Enter')
  const chat = dialog('Thread with Nova')
  const composer = chat.getByLabel('Message Nova')
  await composer.fill('Keep this draft')
  assert.equal(await chat.getAttribute('aria-modal'), 'false')
  assert.equal(await page.locator('main').evaluate((el) => el.inert), false)
  await press('Control+k')
  await focused(dialog('Quick search').getByRole('combobox'))
  assert.equal(await page.getByRole('dialog').count(), 1)
  await press('Escape')
  await focused(composer)
  assert.equal(await composer.inputValue(), 'Keep this draft')
  const link = button('Git changes', chat)
  await link.press('Enter')
  await dialog('Git changes').getByRole('heading').first().waitFor()
  await press('Control+k')
  await focused(dialog('Quick search').getByRole('combobox'))
  await press('Escape')
  await dialog('Git changes').waitFor()
  await press('Escape')
  await focused(link)
  await press('Escape')
  await focused(trigger)
  await press('Control+k')
  const search = dialog('Quick search').getByRole('combobox')
  await search.fill('Fern')
  await page.getByRole('option', { selected: true, name: /^Fern / }).waitFor()
  await press('Enter')
  const dock = dialog('Thread with Fern')
  await dock.waitFor()
  assert.equal(await dock.evaluate((el) => el.contains(document.activeElement)), true)
  await press('Escape')
  await focused(trigger)
}

async function mobile() {
  await page.setViewportSize({ width: 375, height: 710 })
  const sidebar = button('Show sidebar')
  await sidebar.press('Enter')
  await dialog('Workspace navigation').waitFor()
  await press('Shift+Tab')
  await focused(button('Codex offline'))
  await press('Tab')
  await focused(button('Switch workspace'))
  await press('Tab')
  await focused(button('Hide sidebar'))
  await page.locator('.agent-main').filter({ hasText: 'Nova' }).press('Enter')
  assert.equal(await dialog('Thread with Nova').getAttribute('aria-modal'), 'true')
  await press('Escape')
  await focused(sidebar)
  const activity = button('Toggle activity')
  await activity.press('Enter')
  await dialog('Activity').waitFor()
  await press('Tab')
  await focused(button('Close activity'))
  await press('Escape')
  await focused(activity)
  await page.setViewportSize({ width: 667, height: 320 })
  await press('Control+k')
  const box = await dialog('Quick search').boundingBox()
  assert.ok(box.y >= 0 && box.y + box.height <= 320)
  await press('Escape')
}

async function terminalAndRemoval() {
  const snapshot = await relay.state()
  const project = { ...snapshot.projects[0], id: 'temporary', name: 'Temporary', demo: false }
  await page.evaluate((s) => window.publishFixture(s), { ...snapshot, projects: [project] })
  await page.getByRole('heading', { name: 'Temporary' }).waitFor()
  await button('Project tools').press('Enter')
  await button('Terminal').press('Enter')
  const input = dialog('Terminal').locator('.xterm-helper-textarea')
  await input.waitFor({ state: 'attached' })
  await page.waitForSelector('.xterm-helper-textarea:focus', { state: 'attached' })
  await press('Tab')
  await press('Escape')
  assert.equal(await input.evaluate((el) => el === document.activeElement), true)
  await press('Shift+Escape')
  await focused(button('Close terminal'))
  await press('Escape')
  await button('New task').press('Enter')
  await dialog('New task').locator('[name=title]').fill('Only for the temporary project')
  await page.evaluate((s) => window.publishFixture(s), snapshot)
  await dialog('New task').waitFor({ state: 'hidden' })
  await button('New task').press('Enter')
  assert.equal(await dialog('New task').locator('[name=title]').inputValue(), '')
}

try {
  await start()
  await launcher()
  await thread()
  await mobile()
  await terminalAndRemoval()
  assert.deepEqual(errors, [])
  console.log('Keyboard navigation, focus restoration and project removal passed.')
} finally {
  await relay.cleanup(browser)
}
