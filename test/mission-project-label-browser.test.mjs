import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

// The project and run together identify the result. All local IDs match
// across checkouts, and both runs have the same goal and stage title.
function project(tag) {
  const p = makeProject('Atlas', '/private/' + tag, 'main')
  p.id = 'checkout-' + tag
  p.workers = [{ id: 'agent', name: 'Kai', role: 'Engineer', skin: 0, chat: [] }]
  p.missions = ['latest', 'prior'].map((id, i) => ({
    id,
    goal: 'Ship release',
    at: 2000 - i,
    steps: [{ id: 'verify', task: id + '-task' }],
  }))
  p.tasks = p.missions.map(({ id, at, steps }) => ({
    id: steps[0].task,
    worker: 'agent',
    title: 'Verify build',
    status: 'completed',
    deps: [],
    at,
    result: 'Verified ' + tag + ' ' + id,
  }))
  return p
}

test('same-name projects stay identifiable from Overview through mission progress and completed tasks', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(4500)
  const app = await workspaceBundle({ production: true, fonts: true })
  const state = {
    projects: [project('west0002'), project('east0001')],
    online: true,
    signedIn: true,
    models: [],
  }
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path.startsWith('/api/')) errors.push(path)
    return route.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((initial) => {
    localStorage.setItem('relay:prefs', JSON.stringify({ start: 'overview' }))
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
  const dialog = page.getByRole('dialog')
  const mission = dialog.locator('.ms-head')
  const picker = dialog.locator('.ms-goals select')
  await page
    .getByRole('article', { name: 'Atlas · east0001' })
    .getByRole('button', { name: /Ship release/ })
    .click()
  assert.equal(await picker.inputValue(), 'latest')
  await picker.selectOption('prior')
  assert.match(await picker.locator('option:checked').innerText(), /^Run 1 · Ship release/)
  async function checkHeader(header, name) {
    assert.ok((await header.innerText()).includes(name))
    assert.doesNotMatch(await header.innerText(), /west0002|private/)
    const tag = header.getByText('· east0001', { exact: true })
    assert.ok(
      await tag.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const area = el.parentElement.getBoundingClientRect()
        return (
          r.width > 0 &&
          r.left >= area.left - 1 &&
          r.right <= area.right + 1 &&
          el.scrollWidth <= el.clientWidth + 1 &&
          r.right <= innerWidth
        )
      }),
    )
    assert.ok(await header.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  }
  await checkHeader(mission, 'Atlas')
  assert.match(await mission.innerText(), /Live/)
  await dialog.locator('.ms-node').filter({ hasText: 'Verify build' }).click()
  await dialog.getByText('Verified east0001 prior', { exact: true }).waitFor()
  const task = dialog.locator('.rd-head')
  await checkHeader(task, 'Atlas')
  const long = 'Shared'.repeat(12)
  for (const p of state.projects.reverse()) p.name = long
  await page.setViewportSize({ width: 320, height: 680 })
  await page.evaluate((s) => window.publish(s), state)
  await task.getByText(long, { exact: true }).waitFor()
  await checkHeader(task, long)
  await dialog.getByRole('button', { name: 'Back', exact: true }).click()
  assert.equal(await picker.inputValue(), 'prior')
  await checkHeader(mission, long)
  assert.deepEqual(errors, [])
})
