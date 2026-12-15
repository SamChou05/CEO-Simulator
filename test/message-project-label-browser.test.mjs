import { workspaceLink } from './helpers/workspace-nav.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function checkout(id) {
  const p = makeProject('API', '/private/' + id, 'main')
  p.id = id
  p.workers = ['sender', 'recipient'].map((id, skin) => ({
    id,
    name: 'Kai',
    skin,
    role: 'Engineer',
    chat: [],
  }))
  p.messages = ['Recent note', 'Approved release'].map((text, index) => ({
    id: 'm' + index,
    text,
    kind: 'message',
    from: 'sender',
    to: 'recipient',
    state: 'acted',
    at: 100 - index * 10,
    receivedAt: 101 - index * 10,
    actedAt: 102 - index * 10,
  }))
  return p
}

test('Messages keeps the Overview project tag through filtering, receipt review and Show on Map', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const app = await workspaceBundle({ production: true, fonts: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 1366, height: 820 } })
  page.setDefaultTimeout(4500)
  const east = checkout('checkout-east0001'),
    west = checkout('checkout-west0002')
  const state = { projects: [west, east], online: true, signedIn: true, models: [] }
  const calls = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path.startsWith('/api/')) calls.push(path)
    if (path === '/api/state') return route.fulfill({ json: state })
    return route.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((initial) => {
    localStorage.setItem('relay:project', initial.projects[0].id)
    localStorage.setItem('relay:view', 'list')
    localStorage.setItem('relay:prefs', JSON.stringify({ start: 'last' }))
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (s) => fn({ data: JSON.stringify(s) })
        window.publish(initial)
      }
      close() {}
    }
  }, state)
  await page.addStyleTag({ content: app('.css') })
  await page.addScriptTag({ content: app('.js') })
  const publish = () => page.evaluate((s) => window.publish(s), state)
  const messages = await workspaceLink(page, 'Messages')
  await messages.press('Enter')
  const rows = page.locator('.records .record').filter({ hasText: 'Approved release' })
  const row = rows.filter({ hasText: 'east0001' })
  await row.waitFor()
  assert.equal(await rows.count(), 2)
  assert.deepEqual(await rows.locator('small').allTextContents(), [
    'API · west0002 · message',
    'API · east0001 · message',
  ])
  assert.doesNotMatch(await rows.evaluateAll((rows) => rows.map((el) => el.outerHTML).join('')), /private/)
  await page.getByLabel('Filter by project').selectOption(east.id)
  assert.equal(await rows.count(), 1)
  await page.setViewportSize({ width: 320, height: 660 })
  east.name = 'Service'.repeat(15)
  west.name = east.name.toLowerCase()
  await publish()
  const tagVisible = async (scope) => {
    const tag = scope.getByText('· east0001', { exact: true })
    await tag.waitFor()
    assert.ok(
      await tag.evaluate((el) => {
        const r = el.getBoundingClientRect(),
          box = el.closest('small,.rd-head').getBoundingClientRect()
        return (
          r.left >= Math.max(box.left, 0) - 1 && r.right <= Math.min(box.right, innerWidth) + 1 && r.width > 0
        )
      }),
    )
  }
  await row.getByText(east.name, { exact: true }).waitFor()
  const filter = page.getByLabel('Filter by project')
  assert.ok((await filter.locator('option:checked').textContent()).endsWith(' · east0001'))
  assert.doesNotMatch(await filter.innerText(), /private/)
  await tagVisible(row)
  await row.press('Enter')
  const dialog = page.getByRole('dialog')
  const head = dialog.locator('.rd-head')
  await tagVisible(head)
  state.projects.reverse()
  for (const p of state.projects) {
    p.workers.reverse()
    p.name = 'API'
  }
  await publish()
  await head.getByText('API', { exact: true }).waitFor()
  assert.match(await head.textContent(), /API · east0001/)
  assert.doesNotMatch(await dialog.innerText(), /west0002|private/)
  await dialog.getByRole('button', { name: 'Show on Map', exact: true }).press('Enter')
  await page.locator('.mi-row:focus').filter({ hasText: 'Approved release' }).waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:project')), east.id)
  await page.keyboard.press('Enter')
  await tagVisible(head)
  await dialog.locator('.rd-identity').first().press('Enter')
  await dialog.locator('.rd-outgoing.rd-highlight').filter({ hasText: 'Approved release' }).waitFor()
  await tagVisible(head)
  await dialog.getByRole('button', { name: 'Back', exact: true }).press('Enter')
  await tagVisible(head)
  state.projects = [east]
  await publish()
  await head.locator('.message-project').waitFor({ state: 'detached' })
  assert.doesNotMatch(await head.innerText(), /API|east0001/)
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})
