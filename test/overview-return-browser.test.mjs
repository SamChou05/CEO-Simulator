import { workspaceLink } from './helpers/workspace-nav.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function project(id, name) {
  return {
    id,
    name,
    cwd: '/repos/' + id,
    branch: 'main',
    workers: [{ id: 'agent', name: 'Luna', role: 'Plan', skin: 1, chat: [] }],
    brief: { goals: '', constraints: '', conventions: '' },
    events: [],
    issues: [],
    messages: [],
    tasks: [],
    notes: [],
  }
}

test('Overview returns to the last project view even with the sidebar hidden', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to check Overview navigation')
  }
  t.after(() => browser.close())
  const bundle = await workspaceBundle({ fonts: true, production: true })
  const page = await browser.newPage({ offline: true, hasTouch: true })
  const errors = []
  const historyReads = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(4000)
  const south = project('south', 'South')
  const north = project('north', 'North')
  for (const project of [north, south]) {
    // Deliberately reuse both worker IDs across repositories.
    project.workers.push({ id: 'peer', name: 'Rio', role: 'Test', skin: 2, chat: [] })
    project.messages.push({
      id: 'question',
      from: 'agent',
      to: 'peer',
      at: Date.now(),
      kind: 'question',
      text: 'Confirm the ' + project.name + ' build?',
      state: 'sent',
    })
  }
  const origin = 'https://relay.invalid/'
  await page.route('**/*', (route) => {
    const request = route.request()
    const path = request.url().slice(origin.length)
    if (!path)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><div id="root"></div>',
      })
    if (path === 'relay.svg') return route.fulfill({ status: 204 })
    if (path === 'api/action' && request.postDataJSON().type === 'history') {
      const { project } = request.postDataJSON()
      historyReads.push(project)
      return route.fulfill({
        json: {
          result: [
            { id: 'archived', kind: 'warning', text: 'Archive for ' + project, at: Date.now() - 5000 },
          ],
        },
      })
    }
    errors.push(request.url())
    return route.abort()
  })
  await page.addInitScript(() => {
    window.EventSource = class {
      constructor() {
        window.publish = (projects) =>
          this.onmessage({ data: JSON.stringify({ projects, online: true, signedIn: true }) })
      }
      close() {}
    }
  })
  await page.goto(origin)
  await page.evaluate(() => {
    localStorage.setItem('relay:prefs', JSON.stringify({ start: 'map', sidebar: false }))
    localStorage.setItem('relay:project', 'north')
  })
  const start = async () => {
    await page.addStyleTag({ content: bundle('.css') })
    await page.addScriptTag({ content: bundle('.js') })
    await page.waitForFunction(() => !!window.publish)
  }
  await start()
  const publish = (projects) => page.evaluate((rows) => window.publish(rows), projects)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const back = (p, view) => button('Back to ' + p.name + ' · ' + view)
  const overview = async () => {
    await page.getByTitle('Show sidebar').click()
    await button('Overview').click()
    await page.locator('.ov').waitFor()
    if (await page.getByTitle('Hide sidebar').isVisible()) await page.getByTitle('Hide sidebar').click()
    await page.getByTitle('Show sidebar').waitFor()
  }
  const at = async (p, view) => {
    await page.getByRole('heading', { name: p.name, exact: true, level: 1 }).waitFor()
    assert.equal(await button(view).getAttribute('aria-pressed'), 'true')
    assert.equal(await page.evaluate(() => localStorage.getItem('relay:project')), p.id)
  }
  await publish([south, north])
  await at(north, 'Map')
  const layer = (name) =>
    page.getByRole('group', { name: 'Map layers' }).getByRole('button', { name, exact: true })
  const edge = page.locator('.team-map-link')
  await layer('Messages').click()
  await edge.click()
  await button('Clear selection').waitFor()
  await overview()
  // Three busy projects can have years of history. Opening Overview should use
  // only the snapshot, even when a selected event falls out of that window.
  const third = project('third', 'Third')
  const warning = { id: 'shared', kind: 'warning', text: 'Review South changes', at: Date.now() }
  await publish([third, north, { ...south, events: [warning] }])
  await page.getByText(warning.text, { exact: true }).click()
  const activity = page.getByRole('button', { name: 'Close activity', exact: true })
  await activity.waitFor()
  await publish([third, { ...north, events: [{ ...warning, text: 'Other project' }] }, south])
  await page.getByText('Other project', { exact: true }).waitFor()
  assert.match(await page.locator('.utility').innerText(), /Review South changes/)
  await activity.click()
  assert.deepEqual(historyReads, [])
  await page.getByTitle('Show sidebar').click()
  await (await workspaceLink(page, 'Activity')).click()
  for (const p of [north, south, third])
    await page.getByText('Archive for ' + p.id, { exact: true }).waitFor()
  assert.deepEqual(historyReads.slice().sort(), ['north', 'south', 'third'])
  await button('Overview').click()
  await page.locator('.ov').waitFor()
  if (await page.getByTitle('Hide sidebar').isVisible()) await page.getByTitle('Hide sidebar').click()
  await publish([south, north])
  await button('Project brief for South').click()
  await button('Close').click()
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:project')), south.id)
  await back(north, 'Map').waitFor()
  // The header follows this tab's last workspace, even across an Overview
  // reload when the global selection and view now point somewhere else.
  await page.evaluate(() => {
    localStorage.setItem('relay:prefs', JSON.stringify({ start: 'overview', sidebar: false }))
    localStorage.setItem('relay:view', 'office')
  })
  await page.reload()
  await start()
  // Similar aliases in another project must not obscure which checkout
  // owns the last selected connection, including with the sidebar hidden.
  await publish([{ ...south, name: 'North ' }, north])
  await button('Back to North · north · Map').press('Enter')
  await page.getByRole('heading', { level: 1, name: 'North · north', exact: true }).waitFor()
  assert.equal(await page.locator('header .workspace-heading .project-tag').innerText(), 'north')
  await publish([south, north])
  await at(north, 'Map')

  assert.equal(await layer('Messages').getAttribute('aria-pressed'), 'true')
  assert.equal(await edge.getAttribute('aria-pressed'), 'true')
  await button('Clear selection').waitFor()
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(sessionStorage)), /Confirm the North build/)
  // A vanished link must stop filtering the map, even if it reappears later.
  await publish([south, { ...north, messages: [] }])
  await edge.waitFor({ state: 'detached' })
  await publish([south, north])
  assert.equal(await edge.getAttribute('aria-pressed'), 'false')
  await button('Focus Luna').click()
  await overview()
  await publish([south, { ...north, workers: [{ ...north.workers[0], name: 'Sky' }, north.workers[1]] }])
  await back(north, 'Map').click()
  assert.equal(await button('Focus Sky').getAttribute('aria-pressed'), 'true')
  await button('Clear selection').click()
  await button('List').click()
  await button('Map').click()
  assert.equal(await button('Focus Sky').getAttribute('aria-pressed'), 'false')

  await page.evaluate(() => {
    const save = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, data) {
      if (this === sessionStorage) throw new DOMException('No space', 'QuotaExceededError')
      return save.call(this, key, data)
    }
  })
  await button('List').click()
  await overview()
  const renamed = { ...north, name: 'North renamed' }
  await publish([renamed, south])
  await back(renamed, 'List').click()
  await at(renamed, 'List')
  await overview()
  await publish([south, project('replacement', renamed.name)])
  await back(renamed, 'List').waitFor({ state: 'hidden' })
  assert.equal(await page.getByRole('button', { name: /^Back to / }).count(), 0)

  await page.setViewportSize({ width: 320, height: 640 })
  await button('Open South office').tap()
  await at(south, 'Office')
  await button('Map').click()
  assert.equal(await layer('All').getAttribute('aria-pressed'), 'true')
  assert.equal(await edge.getAttribute('aria-pressed'), 'false')
  await button('Office').click()
  await overview()
  const long = {
    ...south,
    name: 'South-' + 'checkout'.repeat(14),
    issues: [
      {
        id: 'review',
        title: 'Check build',
        kind: 'question',
        reason: 'Required',
        worker: 'agent',
        at: Date.now(),
      },
    ],
  }
  await publish([north, long])
  const target = back(long, 'Office')
  await target.waitFor()
  await page.evaluate(() => document.fonts.ready)
  for (const width of [717, 320]) {
    await page.setViewportSize({ width, height: 640 })
    assert.ok(
      await target.evaluate((el) => {
        const header = el.closest('header')
        const title = header.querySelector('h1')
        const box = el.getBoundingClientRect()
        return (
          box.left >= 0 &&
          box.right <= innerWidth &&
          box.height >= 34 &&
          header.scrollWidth <= header.clientWidth + 1 &&
          title.scrollWidth <= title.clientWidth + 1 &&
          el.scrollWidth <= el.clientWidth + 1
        )
      }),
    )
  }
  await target.tap()
  await at(long, 'Office')
  assert.equal(historyReads.length, 3)
  assert.deepEqual(errors, [])
})
