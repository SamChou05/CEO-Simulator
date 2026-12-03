import { workspaceLink } from './helpers/workspace-nav.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

const name = 'Atlas mobile platform verification'
const completion = 'Completed “Verify profile route”'

function fixture(id, at) {
  const p = makeProject(name, '/private/checkout/' + id, 'main')
  p.id = id
  for (const worker of ['owner', 'backup']) {
    p.workers.push({ id: worker, name: 'QA', role: 'Engineer', skin: 1, chat: [] })
    p.tasks.push({
      id: 'verify-' + worker,
      worker,
      title: 'Verify profile route',
      at,
      deps: [],
      status: 'completed',
      result: 'Verified by ' + id + ' ' + worker,
    })
  }
  p.missions = ['backup', 'owner'].map((worker, index) => ({
    id: 'run-' + worker,
    goal: 'Publish profile',
    at: at - index,
    steps: [{ id: 'stage', task: 'verify-' + worker }],
  }))
  p.events = [{ id: 'done', kind: 'task', text: completion, at, worker: 'backup', ref: 'verify-backup' }]
  return p
}

test('390px: Overview and filtered Activity distinguish the exact project and agent after reorder', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const bundle = await workspaceBundle({ production: true, fonts: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 720 } })
  page.setDefaultTimeout(5000)
  const errors = [],
    reads = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/action') {
      const { type, project } = route.request().postDataJSON()
      if (type === 'history') {
        reads.push(project)
        return route.fulfill({ json: { result: [] } })
      }
      errors.push(type)
    }
    errors.push(path)
    return route.abort()
  })
  const at = Date.now() - 10000
  const east = fixture('east', at),
    west = fixture('west', at - 1)
  await page.goto('https://relay.invalid/')
  await page.evaluate(
    (projects) => {
      localStorage.setItem('relay:prefs', JSON.stringify({ start: 'overview' }))
      window.EventSource = class {
        set onmessage(fn) {
          window.publish = (projects) => fn({ data: JSON.stringify({ projects, online: false }) })
          window.publish(projects)
        }
        close() {}
      }
    },
    [east, west],
  )
  await page.addStyleTag({ content: bundle('.css') })
  await page.addScriptTag({ content: bundle('.js') })
  const rows = page.locator('.records .event-row')
  const row = (project, worker = 'backup') =>
    page.getByRole('button', {
      name: new RegExp('QA · ' + worker + ' ' + name + ' · ' + project + '.*' + completion),
    })
  async function visible(project, worker) {
    const item = row(project, worker)
    await item.scrollIntoViewIfNeeded()
    assert.doesNotMatch(await item.innerHTML(), /private\/checkout/)
    for (const part of ['strong', 'small bdi:last-child']) {
      assert.ok(
        await item.locator(part).evaluate((el) => {
          const box = el.getBoundingClientRect()
          const parent = el.closest('.inline').getBoundingClientRect()
          return (
            box.width > 0 &&
            box.height > 0 &&
            box.left >= Math.max(0, parent.left) &&
            box.right <= Math.min(innerWidth, parent.right) + 1 &&
            el.scrollWidth <= el.clientWidth + 1 &&
            el.scrollHeight <= el.clientHeight + 1
          )
        }),
      )
    }
  }
  async function openEast() {
    await row('east').filter({ hasText: 'Run 2 · Publish profile' }).press('Enter')
    await page.getByRole('dialog').getByText('Run 2 · Publish profile', { exact: true }).waitFor()
    await page.getByRole('dialog').getByText('Verified by east backup', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
  }
  await rows.first().waitFor()
  await page.evaluate(() => document.fonts.ready)
  await visible('east')
  await visible('west')
  assert.match(await rows.first().innerText(), /east/)
  // A colleague finishes a different assignment with identical wording.
  west.events.unshift({ ...west.events[0], id: 'other', at: at + 1, worker: 'owner', ref: 'verify-owner' })
  await page.evaluate((projects) => window.publish(projects), [west, east])
  await visible('west', 'owner')
  assert.match(await rows.first().innerText(), /west/)
  await openEast()
  assert.deepEqual(reads, [])
  await page.getByTitle('Show sidebar', { exact: true }).press('Enter')
  await (await workspaceLink(page, 'Activity')).press('Enter')
  const filter = page.getByLabel('Filter by project', { exact: true })
  await filter.waitFor()
  await visible('west', 'owner')
  await visible('east')
  await filter.selectOption('east')
  await visible('east')
  assert.equal(await rows.count(), 1)
  // The same agent completed two same-title runs. Only the task links distinguish them.
  east.tasks[0].worker = 'backup'
  east.tasks[0].result = 'Prior result'
  east.events.unshift({ ...east.events[0], id: 'earlier', at: at - 1, ref: 'verify-owner' })
  await page.evaluate((projects) => window.publish(projects), [west, east])
  const earlier = row('east').filter({ hasText: 'Run 1 · Publish profile' })
  await earlier.waitFor()
  assert.match(await earlier.innerText(), /Task #verify-o/)
  const search = page.getByRole('searchbox')
  await search.fill('Run 1 · Publish profile')
  await row('east').filter({ hasText: 'Run 2' }).waitFor({ state: 'detached' })
  assert.equal(await earlier.count(), 1)
  await search.fill('Task #verify-o')
  await earlier.press('Enter')
  await page.getByRole('dialog').getByText('Prior result', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await search.fill('· east')
  await openEast()
  assert.deepEqual(reads.sort(), ['east', 'west'])
  assert.deepEqual(errors, [])
})
