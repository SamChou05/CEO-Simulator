// Offline Chromium check of the real source bundle at the desktop origin and
// content sizes. Every request is intercepted. No native window or Relay host.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('desktop workspace keeps settings across a reload at the app origin and fits its minimum size', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const bundle = await workspaceBundle({ production: true, fonts: true })
  const origin = 'http://127.0.0.1:14321'
  const page = await browser.newPage({
    viewport: { width: 1320, height: 820 },
    reducedMotion: 'reduce',
    offline: true,
  })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', async (route) => {
    const { origin: requested, pathname } = new URL(route.request().url())
    if (requested === origin) {
      if (pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div><script src="/app.js"></script>',
        })
      if (pathname === '/app.js')
        return route.fulfill({ contentType: 'text/javascript', body: bundle('.js') })
      if (pathname === '/app.css') return route.fulfill({ contentType: 'text/css', body: bundle('.css') })
      if (pathname === '/relay.svg')
        return route.fulfill({ path: 'public/relay.svg', contentType: 'image/svg+xml' })
    }
    errors.push(route.request().url())
    return route.abort()
  })
  const project = makeProject('Garden', '/fixture', 'main')
  await page.addInitScript((project) => {
    window.EventSource = class {
      set onmessage(callback) {
        callback({
          data: JSON.stringify({ projects: [project], online: false, signedIn: false, models: [] }),
        })
      }
      close() {}
    }
  }, project)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const settings = async () => {
    await button('Project tools').waitFor()
    await page.keyboard.press('ControlOrMeta+,')
    await button('Workspace').click()
    return page.getByLabel('Chat text size')
  }
  await page.goto(origin)
  assert.equal(await page.evaluate(() => window.isSecureContext), true)
  const chat = await settings()
  await chat.selectOption('larger')
  await button('Close settings').click()
  await page.reload()
  await settings()
  assert.equal(await chat.inputValue(), 'larger')
  await page.setViewportSize({ width: 840, height: 560 })
  await chat.selectOption('default')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.keyboard.press('Escape')
  await button('Close settings').waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 1320, height: 820 })
  await button('Project tools').waitFor()
  assert.equal(page.url(), origin + '/')
  assert.deepEqual(errors, [])
})
