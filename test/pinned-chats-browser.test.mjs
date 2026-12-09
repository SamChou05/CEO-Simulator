import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('Pinned chats reuse sidebar pins and preserve separate unsent drafts without requests', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const p = makeProject('Garden', '/fixture/garden', 'main')
  p.id = 'garden'
  p.workers = ['Kai', 'Kai', 'Nova', 'Silent', 'Former', 'Long agent label for release verification'].map(
    (name, i) => ({
      id: 'worker-' + String(i + 1).repeat(6),
      name,
      role: 'Engineer',
      skin: i,
      archived: name === 'Former',
      chat: [{ id: 'reply-' + i, role: 'agent', text: 'Private reply ' + i, at: 1 }],
    }),
  )
  const [a, b, , quiet, archived, long] = p.workers
  const snapshot = { projects: [p], online: true, signedIn: true, models: [] }
  const pins = [a.id, b.id, quiet.id, archived.id, long.id, 'removed']
  const assets = await workspaceBundle({ fonts: true, production: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><body style="margin:0"><div id="root"></div>',
      })
    if (path === '/api/state') return route.fulfill({ json: snapshot })
    if (path !== '/relay.svg') errors.push(path)
    return route.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate(
    ({ snapshot, pins }) => {
      localStorage.setItem('relay:view', 'map')
      localStorage.setItem(
        'relay:prefs',
        JSON.stringify({
          dock: true,
          keys: { focus: 'mod+shift+f' },
          projectViews: {
            garden: { pins: [...pins, null, 7], order: {} },
            other: { pins: 1, order: ['first'], label: 'Other' },
          },
        }),
      )
      window.EventSource = class {
        set onmessage(fn) {
          window.publish = (data) => fn({ data: JSON.stringify(data) })
          window.publish(snapshot)
        }
        close() {}
      }
    },
    { snapshot, pins },
  )
  await page.addStyleTag({ content: assets('.css') })
  await page.addScriptTag({ content: assets('.js') })
  const row = page.getByRole('toolbar', { name: 'Pinned chats' })
  const pinned = (name) => row.getByRole('button', { name: 'Open pinned chat with ' + name, exact: true })
  const option = async (name, action) => {
    await page.getByRole('button', { name: 'Options for agent ' + name, exact: true }).click()
    await page.getByRole('menu').getByText(action, { exact: true }).click()
  }
  const hide = () => page.getByTitle('Hide sidebar').click()
  const first = 'Kai · 111111',
    second = 'Kai · 222222'
  const message = (name) => page.getByRole('textbox', { name: 'Message ' + name, exact: true })
  const press = (key) => page.keyboard.press(key)
  await option('Nova', 'Pin agent')
  const views = await page.evaluate(() => JSON.parse(localStorage.getItem('relay:prefs')).projectViews)
  assert.equal(views.garden.order, undefined)
  assert.deepEqual(views.garden.pins, [...pins, p.workers[2].id])
  assert.deepEqual(views.other, { order: ['first'], label: 'Other' })
  await option('Silent', 'Snooze for 1 hour')
  assert.equal(await row.count(), 0)
  await hide()
  await pinned('Nova').waitFor()
  assert.equal(await row.getByRole('button').count(), 4)
  assert.equal(await pinned('Silent').count(), 0)
  assert.equal(await pinned('Former').count(), 0)
  await press('Control+Shift+f')
  await row.waitFor({ state: 'hidden' })
  await press('Escape')
  await pinned(first).click()
  await message(first).fill('Private draft one')
  assert.equal(await pinned(first).getAttribute('aria-current'), 'true')
  assert.match(await pinned(first).getAttribute('aria-description'), /Unsent draft/)
  await pinned(first).press('ArrowRight')
  await pinned(second).and(page.locator(':focus')).waitFor()
  await press('Enter')
  await message(second).fill('Private draft two')
  assert.doesNotMatch(await row.evaluate((el) => el.outerHTML), /Private|draft one|draft two/)
  await press('Control+Shift+1')
  assert.equal(await message(first).inputValue(), 'Private draft one')
  await pinned(second).click()
  assert.equal(await message(second).inputValue(), 'Private draft two')
  await press('Escape')
  await page.getByTitle('Show sidebar').click()
  await option('Nova', 'Unpin agent')
  await hide()
  assert.equal(await pinned('Nova').count(), 0)

  // A duplicate cannot take over an open conversation or expose its draft.
  await pinned(second).click()
  p.workers.unshift({ ...b, name: 'Duplicate' })
  await page.evaluate((data) => window.publish(data), snapshot)
  await pinned(second).waitFor({ state: 'hidden' })
  assert.equal(await pinned('Duplicate').count(), 0)
  await page.getByText('Item unavailable', { exact: true }).waitFor()
  assert.equal(await page.locator('.rd-drawer textarea').count(), 0)
  p.workers.shift()
  await page.evaluate((data) => window.publish(data), snapshot)
  assert.equal(await message(second).inputValue(), 'Private draft two')
  const duplicate = { ...p, cwd: '/fixture/duplicate', name: 'Duplicate' }
  await page.evaluate((data) => window.publish(data), { ...snapshot, projects: [duplicate, p] })
  await page.getByText('Item unavailable', { exact: true }).waitFor()
  assert.equal(await page.locator('.rd-drawer textarea').count(), 0)
  assert.equal(await row.count(), 0)
  await page.evaluate((data) => window.publish(data), snapshot)
  assert.equal(await message(second).inputValue(), 'Private draft two')
  await press('Escape')
  await pinned(second).waitFor()
  await page.setViewportSize({ width: 320, height: 640 })
  await pinned(first).press('End')
  await pinned(long.name).and(page.locator(':focus')).waitFor()
  assert.ok(
    await pinned(long.name).evaluate(
      (el) =>
        el.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth,
    ),
  )
  assert.ok(await row.evaluate((el) => el.getBoundingClientRect().height < 52))
  await press('Home')
  await pinned(first).and(page.locator(':focus')).waitFor()
  await press('Enter')
  assert.equal(await message(first).inputValue(), 'Private draft one')
  await press('Escape')
  p.workers = p.workers.filter((worker) => worker.name === 'Nova' || worker.id === quiet.id)
  await page.evaluate((data) => window.publish(data), snapshot)
  await row.waitFor({ state: 'hidden' })
  assert.deepEqual(errors, [])
})
