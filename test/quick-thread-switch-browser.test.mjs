import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function project(id, demo = false) {
  return {
    id,
    name: 'Workspace',
    demo,
    branch: 'main',
    workers: [
      {
        id: 'qa',
        name: 'Morgan',
        role: 'Engineer',
        skin: 1,
        chat: [{ id: 'reply', role: 'agent', text: 'Private reply for ' + id, at: 100 }],
      },
    ],
    issues: [],
    tasks: [],
    messages: [],
    notes: [],
    events: [],
    brief: { goals: '', constraints: '', conventions: '' },
  }
}

test('empty Quick Open promotes exact threads without displacing commands or exposing chat', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ fonts: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 810 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) =>
    route.request().isNavigationRequest()
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
      : route.abort(),
  )
  await page.goto('https://relay.invalid/')
  await page.addStyleTag({ content: output('.css') })
  await page.evaluate(() => {
    sessionStorage.setItem(
      'relay:recent-threads:v1',
      JSON.stringify([
        { project: 'demo', worker: 'qa', demo: true },
        { project: 'harbor', worker: 'qa', demo: false },
      ]),
    )
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (projects) =>
          fn({ data: JSON.stringify({ online: true, signedIn: true, projects }) })
      }
      close() {}
    }
  })
  await page.addScriptTag({ content: output('.js') })
  await page.waitForFunction(() => !!window.publish)
  const atlas = project('atlas')
  const harbor = project('harbor')
  const beacon = project('beacon')
  const demo = project('demo', true)
  const gate = { id: 'gate', kind: 'permission', title: 'Private request', at: 100, worker: 'qa' }
  atlas.issues = demo.issues = [gate]
  beacon.tasks = [
    { id: 'wait', title: 'Private assignment', worker: 'qa', status: 'waiting', deps: [], at: 100 },
  ]
  const publish = () => page.evaluate((rows) => window.publish(rows), [atlas, harbor, beacon, demo])
  const press = (key) => page.keyboard.press(key)
  const search = page.getByRole('dialog', { name: 'Quick search' })
  const options = search.getByRole('option')
  const selected = search.getByRole('option', { selected: true })
  const thread = page.getByRole('dialog', { name: 'Thread with Morgan' })
  await publish()
  await page.locator('header h1').waitFor()
  await press('Control+k')
  await selected.filter({ hasText: 'New task' }).waitFor()
  assert.doesNotMatch(await search.innerText(), /Private/)
  assert.equal(await options.filter({ hasText: 'Morgan' }).count(), 4)
  await press('ArrowDown')
  assert.match(await selected.innerText(), /Add agent/)
  await press('ArrowDown')
  assert.match(await selected.innerText(), /Workspace · harbor.*Recent/s)
  assert.match(await options.nth(3).innerText(), /Workspace · atlas.*Needs you/s)
  assert.match(await options.nth(4).innerText(), /Workspace · beacon.*Waiting/s)
  await press('Enter')
  await thread.getByText('Private reply for harbor').waitFor()

  await page.setViewportSize({ width: 320, height: 700 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await press('Control+k')
  await options.nth(2).filter({ hasText: 'Needs you' }).waitFor()
  await press('ArrowDown')
  await press('ArrowDown')
  assert.match(await selected.innerText(), /Workspace · atlas/)
  // A live rank change follows the selected identity, even after it drops out of the suggestions.
  atlas.issues = []
  beacon.tasks[0].status = 'working'
  await publish()
  await options.nth(2).filter({ hasText: 'Working' }).waitFor()
  assert.match(await selected.innerText(), /Workspace · atlas/)
  assert.ok(await search.getByRole('listbox').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await press('Enter')
  await thread.getByText('Private reply for atlas').waitFor()
  await press('Control+k')
  await options.nth(2).filter({ hasText: 'harbor' }).waitFor()
  await press('ArrowDown')
  await press('ArrowDown')
  harbor.workers[0].archived = true
  await publish()
  await search.getByText(/Choose a result again/).waitFor()
  assert.equal(await selected.count(), 0)
  await press('Enter')
  await search.waitFor()
  await press('Escape')
  await thread.getByText('Private reply for atlas').waitFor()
  // Pins still lead, and a live thread beyond the normal result limit stays reachable.
  atlas.workers.push(
    ...Array.from({ length: 76 }, (_, i) => ({
      id: 'helper-' + i,
      name: 'Helper ' + i,
      role: 'Designer',
      skin: 1,
      chat: [],
    })),
  )
  await page.evaluate(() => {
    const key = 'relay:prefs'
    localStorage.setItem(key, JSON.stringify({ projectViews: { atlas: { pins: ['helper-0'] } } }))
    window.dispatchEvent(new StorageEvent('storage', { key }))
  })
  await publish()
  await press('Control+k')
  await selected.filter({ hasText: 'Helper 0' }).waitFor()
  assert.equal(await options.count(), 75)
  assert.match(await options.nth(1).innerText(), /New task/)
  assert.match(await options.nth(2).innerText(), /Add agent/)
  assert.match(await options.nth(3).innerText(), /beacon.*Working/s)
  await options.nth(3).click()
  await thread.getByText('Private reply for beacon').waitFor()
  assert.deepEqual(errors, [])
})
