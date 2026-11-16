import { workspaceLink } from './helpers/workspace-nav.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function fixture(id, name, at) {
  const p = makeProject(name, '/fixture/' + id, 'main')
  p.id = id
  p.workers = ['Kai', 'Luna', 'Rio'].map((name, skin) => ({
    id: 'w' + skin,
    name,
    skin,
    role: 'Engineer',
    chat: [],
  }))
  p.tasks = [{ id: 't', worker: 'w0', title: 'Check build', at, status: 'completed', deps: [] }]
  p.missions = [{ id: 'run', goal: 'Private release', at, steps: [{ id: 's', task: 't' }] }]
  p.messages = ['first', 'second', 'outside'].map((key, i) => ({
    id: key,
    task: i < 2 ? 't' : undefined,
    text: name + ' note ' + key,
    from: 'w0',
    to: i === 0 ? 'w1' : 'w2',
    kind: 'message',
    at,
    state: 'acted',
    receivedAt: at,
    actedAt: at,
  }))
  return p
}

test('tab-local mission scope restores its Map pair through Overview and retires stale visits', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const app = await workspaceBundle({ production: true })
  const context = await browser.newContext({ offline: true, viewport: { width: 1350, height: 850 } })
  context.setDefaultTimeout(5000)
  const errors = []
  context.on('weberror', (e) => errors.push(e.error().message))
  await context.route('**/*', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/')
      return r.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>',
      })
    if (path === '/app.js') return r.fulfill({ contentType: 'application/javascript', body: app('.js') })
    if (path === '/app.css') return r.fulfill({ contentType: 'text/css', body: app('.css') })
    if (path === '/relay.svg') return r.fulfill({ status: 204 })
    errors.push(path)
    return r.abort()
  })
  const at = Date.now()
  const north = fixture('p1', 'North', at),
    south = fixture('p2', 'South', at)
  await context.addInitScript(
    (initial) => {
      window.EventSource = class {
        set onmessage(fn) {
          window.publish = (projects) =>
            fn({ data: JSON.stringify({ projects, online: true, signedIn: true, models: [] }) })
          window.publish(initial)
        }
        close() {}
      }
    },
    [north, south],
  )
  const page = await context.newPage()
  const url = 'https://relay.invalid/'
  await page.goto(url)
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const filter = (name, tab = page) =>
    tab.getByRole('group', { name: 'Missions in ' + name }).getByRole('combobox')
  const project = (name) => page.locator('.project-name').filter({ hasText: name }).click()
  const publish = (projects) => page.evaluate((rows) => window.publish(rows), projects)
  const overview = () => button('Overview', page.locator('nav')).press('Enter')
  const back = () => button('Back to North · Map').press('Enter')
  await button('Map').click()
  await filter('North').selectOption('run')
  await button('Messages', page.getByRole('group', { name: 'Map layers' })).click()
  await page.locator('.team-map-link[aria-label*="Rio"]').press('Enter')
  await button('Clear selection').waitFor()
  await overview()
  await button('Back to North · Map').waitFor()
  await page.evaluate(() => localStorage.setItem('relay:prefs', JSON.stringify({ start: 'overview' })))
  await page.reload()
  await back()
  assert.equal(await filter('North').inputValue(), 'run')
  await page.locator('.team-map-link[aria-pressed=true][aria-label*="Rio"]').waitFor()
  await page.locator('.mi-row').filter({ hasText: 'North note second' }).waitFor()
  assert.equal(await page.locator('.mi-row').filter({ hasText: 'outside' }).count(), 0)
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify(sessionStorage)),
    /North|Kai|Private release|note second|fixture/,
  )
  // A roster refresh with the same launch must not rewrite the tab selection.
  await page.evaluate(() => {
    const save = Storage.prototype.setItem
    window.filterWrites = 0
    Storage.prototype.setItem = function (key, data) {
      if (this === sessionStorage && key === 'relay:mission-filter:v1') window.filterWrites++
      return save.call(this, key, data)
    }
  })
  await publish([south, { ...north, name: 'Renamed' }])
  assert.equal(await filter('Renamed').inputValue(), 'run')
  assert.equal(await page.evaluate(() => window.filterWrites), 0)
  await publish([north, south])
  await filter('North').waitFor()
  const tab = await context.newPage()
  await tab.goto(url)
  await button('Back to North · Map', tab).click()
  assert.equal(await filter('North', tab).inputValue(), '')
  await tab.close()

  await project('South')
  assert.equal(await filter('South').inputValue(), '')
  await filter('South').selectOption('run')
  await project('North')
  await button('List').click()
  assert.equal(await filter('North').inputValue(), 'run')
  await button('Office').click()
  await button('Clear mission filter').click()
  await page.reload()
  await button('Back to North · Office').click()
  assert.equal(await filter('North').inputValue(), '')
  await (await workspaceLink(page, 'Messages')).click()
  await page.locator('button.record').filter({ hasText: 'South note outside' }).click()
  await button('Show on Map · All missions').click()
  await page.locator('.mi-row:focus').filter({ hasText: 'South note outside' }).waitFor()
  await page.reload()
  await button('Back to South · Map').click()
  assert.equal(await filter('South').inputValue(), '')

  await project('North')
  for (const changed of [
    [south],
    [south, { ...north, demo: true }],
    [south, north, { ...north, name: 'Twin' }],
    [south, { ...north, missions: [] }],
    [south, { ...north, missions: [...north.missions, ...north.missions] }],
    [south, { ...north, missions: [{ ...north.missions[0], at: at + 1 }] }],
    [south, { ...north, missions: [{ ...north.missions[0], steps: [] }] }],
  ]) {
    await filter('North').selectOption('run')
    await overview()
    await button('Back to North · Map').waitFor()
    await publish(changed)
    await page.waitForFunction(() => !sessionStorage.getItem('relay:mission-filter:v1'))
    await publish([north, south])
    await back()
    assert.equal(await filter('North').inputValue(), '')
  }
  // Even the same pair and mission ID in a later launch must start with a fresh Map.
  const relaunched = { ...north, missions: [{ ...north.missions[0], at: at + 1 }] }
  await filter('North').selectOption('run')
  await page.locator('.team-map-link[aria-pressed=true][aria-label*="Rio"]').waitFor()
  await publish([relaunched, south])
  await page.locator('.mission-filter[data-active=false]').waitFor()
  await filter('North').selectOption('run')
  const layers = page.getByRole('group', { name: 'Map layers' })
  await layers.getByRole('button', { name: 'All', exact: true, pressed: true }).waitFor()
  assert.equal(await page.locator('.team-map-link[aria-pressed=true]').count(), 0)

  // A damaged tab record has two entries for North. Even a matching entry
  // must not be restored by choosing the first or last record.
  await page.evaluate(() => {
    const key = 'relay:mission-filter:v1'
    const [entry] = JSON.parse(sessionStorage.getItem(key))
    const original = { ...entry, at: entry.at - 1 }
    sessionStorage.setItem(key, JSON.stringify([original, original]))
  })
  await page.reload()
  await back()
  assert.equal(await filter('North').inputValue(), '')
  // A full session store must not break navigation or bring back an older selection.
  await page.evaluate(() => {
    const save = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, data) {
      if (this === sessionStorage) throw new DOMException('Full', 'QuotaExceededError')
      return save.call(this, key, data)
    }
  })
  await filter('North').selectOption('run')
  await button('List').click()
  assert.equal(await filter('North').inputValue(), 'run')
  await filter('North').selectOption('')
  await button('Map').click()
  assert.equal(await filter('North').inputValue(), '')
  assert.deepEqual(errors, [])
})
