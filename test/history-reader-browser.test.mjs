import { workspaceLink } from './helpers/workspace-nav.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { Store, makeProject, id } from '../server/store.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { EventEmitter } from 'node:events'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('real history reader across Activity reentry, project reset and duplicate IDs', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 1400, height: 900 } })
  page.setDefaultTimeout(5000)
  const db = new Store(':memory:')
  t.after(() => db.close())
  const projects = ['Sky', 'Cloud'].map((name) => makeProject(name, '/fixture/' + name, 'main'))
  const marker = (text, id, at = Date.now()) => ({ id, text, at, kind: 'task', worker: 'ada' })
  for (const p of projects) {
    p.workers.push({ id: 'ada', name: 'Ada', skin: 1, role: 'Engineer', chat: [] })
    const rows = Array.from({ length: 150 }, (_, i) =>
      marker(p.name + ' record ' + i, 'event-' + i, Date.now() - 100000 + i),
    )
    db.save(p, rows)
  }
  const c = new Coordinator(db, Object.assign(new EventEmitter(), { online: false }))
  const snapshot = { projects, online: false }
  const reads = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/api/state') return route.fulfill({ json: snapshot })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path !== '/api/action') {
      errors.push(path)
      return route.abort()
    }
    const action = req.postDataJSON()
    assert.equal(action.type, 'history')
    const result = await c.action(action)
    reads.push([action.project, result.events.length, !!result.base])
    return route.fulfill({ json: { result } })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((s) => {
    window.EventSource = class {
      set onmessage(fn) {
        window.push = (data) => fn({ data: JSON.stringify(data) })
        window.push(s)
      }
      close() {}
    }
  }, snapshot)
  const output = await workspaceBundle({ production: true })
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const nav = async (name) => (await workspaceLink(page, name)).click()
  const rows = page.locator('.records .event-row')
  const shown = (text) => rows.filter({ hasText: text }).first().waitFor()
  await nav('Activity')
  await shown('Sky record 149')
  await shown('Cloud record 149')
  assert.deepEqual(
    reads.slice(0, 2).map((a) => a.slice(1)),
    [
      [150, false],
      [150, false],
    ],
  )
  const [sky, cloud] = projects
  await nav('Overview')
  db.save(sky, [marker('New edit', id())])
  await nav('Activity')
  await shown('New edit')
  await shown('Sky record 149')
  assert.deepEqual(
    reads
      .slice(2, 4)
      .map((a) => a.slice(1))
      .sort(),
    [
      [0, true],
      [1, true],
    ],
  )
  await nav('Overview')
  db.save(cloud, [marker('New baseline', id())], true)
  await nav('Activity')
  await shown('New baseline')
  assert.equal(await rows.filter({ hasText: 'Cloud record 149' }).count(), 0)
  await shown('New edit')
  assert.deepEqual(
    reads
      .slice(4)
      .map((a) => a.slice(1))
      .sort(),
    [
      [0, true],
      [1, false],
    ],
  )
  assert.deepEqual(errors, [])
  console.log(reads.map((a) => a.slice(1)))
})
