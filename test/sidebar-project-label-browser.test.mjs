import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('sidebar keeps the Overview checkout tags visible and actionable after a reorder', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const bundle = await workspaceBundle({ production: true, fonts: true })
  const page = await browser.newPage({
    offline: true,
    hasTouch: true,
    viewport: { width: 1330, height: 810 },
  })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (url === 'https://relay.invalid/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (url === 'https://relay.invalid/relay.svg') return route.fulfill({ status: 204 })
    errors.push(url)
    return route.abort()
  })
  await page.goto('https://relay.invalid/')
  const label = 'LongSharedProjectAliasForMobileReview'
  const checkout = (id) => ({
    ...makeProject(id, '/private/' + id + '/API', 'main'),
    id,
    issues: [{ id: 'review', kind: 'question', title: 'Ready?', at: 1 }],
  })
  const east = checkout('checkout-east0001')
  const west = checkout('checkout-west0002')
  const unique = { ...makeProject('Studio', '/private/studio', 'main'), id: 'studio' }
  const demo = { ...makeProject('Studio', '', 'main'), id: 'demo', demo: true }
  const state = { projects: [east, west, unique, demo], online: true, signedIn: true }
  await page.evaluate(
    (prefs) => {
      localStorage.setItem('relay:prefs', JSON.stringify(prefs))
      window.EventSource = class {
        set onmessage(fn) {
          window.publish = (s) => fn({ data: JSON.stringify(s) })
        }
        close() {}
      }
    },
    {
      start: 'overview',
      showDemo: true,
      density: 'compact',
      sidebarWidth: 200,
      projectViews: { [east.id]: { label, pin: true }, [west.id]: { label, pin: true } },
    },
  )
  await page.addStyleTag({ content: bundle('.css') })
  await page.addScriptTag({ content: bundle('.js') })
  await page.waitForFunction(() => !!window.publish)
  const publish = () => page.evaluate((s) => window.publish(s), state)
  await publish()
  const sidebar = page.locator('.sidebar')
  const names = sidebar.locator('.project-name')
  const title = (tag) => label + ' · ' + tag
  const westButton = sidebar.getByRole('button', { name: title('west0002') + ' 1', exact: true })
  const options = sidebar.getByRole('button', {
    name: 'Options for project ' + title('west0002'),
    exact: true,
  })
  const checkLayout = async () => {
    for (const [tag, project] of [
      ['east0001', east],
      ['west0002', west],
    ]) {
      const name = names.filter({ hasText: tag })
      assert.equal(await name.getAttribute('title'), project.cwd)
      assert.ok(
        await name.evaluate((el) => {
          const text = el.querySelector('strong')
          const id = el.querySelector('bdi')
          const bounds = id.getBoundingClientRect()
          const button = el.getBoundingClientRect()
          return (
            text.clientWidth > 0 &&
            text.scrollWidth > text.clientWidth &&
            bounds.width > 0 &&
            bounds.right <= button.right + 1 &&
            bounds.bottom <= button.bottom + 1 &&
            id.scrollWidth <= id.clientWidth + 1 &&
            el.scrollWidth <= el.clientWidth + 1
          )
        }),
      )
    }
    assert.doesNotMatch(await sidebar.innerText(), /private/)
  }
  await westButton.waitFor()
  for (const tag of ['east0001', 'west0002'])
    await page.getByRole('article', { name: title(tag), exact: true }).waitFor()
  for (const name of ['Studio', 'Studio Demo'])
    assert.ok(await sidebar.getByRole('button', { name, exact: true }).isVisible())
  await checkLayout()
  await options.press('Enter')
  const menu = page.getByRole('menu', { name: title('west0002'), exact: true })
  const caption = menu.getByText(title('west0002'), { exact: true })
  assert.ok(await caption.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.keyboard.press('Escape')
  await page.keyboard.press('Shift+Tab')
  state.projects.reverse()
  await publish()
  await names.first().filter({ hasText: 'west0002' }).waitFor()
  assert.ok(await westButton.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Enter')
  await page.locator('header h1[title="' + west.cwd + '"]').waitFor()
  await page.setViewportSize({ width: 320, height: 568 })
  await page.getByTitle('Show sidebar', { exact: true }).click()
  await westButton.waitFor()
  await checkLayout()
  await names.filter({ hasText: 'east0001' }).click()
  await page.locator('header h1[title="' + east.cwd + '"]').waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:project')), east.id)
  assert.deepEqual(errors, [])
})
