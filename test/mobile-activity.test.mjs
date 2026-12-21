import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('phone navigation reaches the activity sidebar by touch, keyboard and quick search', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for mobile activity')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ fonts: true, production: true })
  const page = await browser.newPage({
    hasTouch: true,
    isMobile: true,
    offline: true,
    viewport: { width: 320, height: 568 },
  })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1.0"><body style="margin:0"><div id="root"></div>',
      })
    if (url.pathname === '/relay.svg') return route.fulfill({ status: 204 })
    if (url.pathname === '/api/action' && route.request().postDataJSON().type === 'history')
      return route.fulfill({ json: { result: [] } })
    errors.push(url.pathname)
    return route.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate(() => {
    const at = Date.now(),
      worker = 'engineer'
    const project = {
      id: 'p',
      name: 'Mobile notifications',
      branch: 'main',
      cwd: '/fixture/mobile',
      workers: [{ id: worker, name: 'Iris', role: 'Engineer', skin: 0, chat: [] }],
      tasks: [],
      messages: [],
      notes: [],
      issues: [{ id: 'q', worker, title: 'Choose a color', kind: 'question', at }],
      events: [
        { id: 'e', worker, at, kind: 'command', text: 'Running command', detail: 'Check client', ref: 'run' },
      ],
    }
    window.EventSource = class {
      set onmessage(fn) {
        fn({ data: JSON.stringify({ projects: [project], online: false }) })
      }
      close() {}
    }
  })
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const open = button('Show sidebar'),
    sidebar = button('Activity sidebar'),
    hide = button('Hide activity sidebar details')
  const feed = page.getByRole('dialog', { name: 'Activity', exact: true })
  async function fits(target) {
    await target.waitFor()
    assert.ok(
      await target.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        return (
          visualViewport.scale === 1 &&
          rect.left >= 0 &&
          rect.right <= innerWidth &&
          el.scrollWidth <= el.clientWidth &&
          document.documentElement.scrollWidth <= innerWidth
        )
      }),
    )
  }
  async function tabTo(target) {
    await target.waitFor()
    for (let n = 0; n < 12; n++) {
      if (await target.evaluate((el) => el === document.activeElement)) return
      await page.keyboard.press('Tab')
    }
    assert.fail('Unreachable with Tab: ' + target)
  }

  // List opens by default on a phone. No shortcuts or zoom required.
  await open.tap()
  await fits(page.getByRole('dialog', { name: 'Workspace navigation' }))
  await button('More').tap()
  await fits(sidebar)
  await sidebar.tap()
  await fits(hide)
  await hide.tap()
  await feed.getByText('Command started').waitFor()
  await fits(feed.locator('.feed'))
  assert.doesNotMatch(await feed.innerText(), /Check client|Iris|Choose a color/)
  await fits(button('Close activity'))
  await button('Close activity').tap()
  assert.equal(await page.getByTitle('List', { exact: true }).getAttribute('aria-pressed'), 'true')

  // The full history button remains separate. Escape returns to the opener.
  await page.getByTitle('Office', { exact: true }).tap()
  await open.press('Enter')
  await tabTo(button('Activity'))
  await page.keyboard.press('Tab')
  assert.ok(await sidebar.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Space')
  await tabTo(button('Show activity sidebar details'))
  await page.keyboard.press('Enter')
  await hide.waitFor()
  await page.keyboard.press('Space')
  await feed.getByText('Command started').waitFor()
  await page.keyboard.press('Escape')
  assert.ok(await open.evaluate((el) => el === document.activeElement))

  // Search used to open the feed behind the still-active navigation dialog.
  await open.tap()
  await page.locator('.open-search').tap()
  await page.getByRole('combobox', { name: 'Search workspace' }).fill('Toggle activity')
  await page.getByRole('option', { name: /Toggle activity/ }).tap()
  await feed.waitFor()
  assert.equal(await page.getByRole('dialog').count(), 1)
  assert.ok(await feed.evaluate((el) => el.contains(document.activeElement)))
  await feed.getByText('Command started').tap()
  const thread = page.getByRole('dialog', { name: 'Thread with Iris' })
  await thread.getByText('Check client', { exact: true }).waitFor()
  await button('Close').tap()
  assert.equal(await page.getByTitle('Office', { exact: true }).getAttribute('aria-pressed'), 'true')
  // Above the compact breakpoint the original header control is sufficient.
  await page.setViewportSize({ width: 356, height: 640 })
  await button('Toggle activity').waitFor()
  await open.tap()
  await button('Activity').waitFor()
  assert.equal(await sidebar.count(), 0)
  await button('Activity').tap()
  await page.locator('.records .event-row').getByText('Check client').waitFor()
  assert.deepEqual(errors, [])
})
