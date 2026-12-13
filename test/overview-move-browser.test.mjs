import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { presentScheduleVersions } from '../server/missions/schedule-review.mjs'
import { makeProject } from '../server/store.mjs'
import { presentProject } from '../server/workspace-tools.mjs'
import { workSignals } from '../src/overview/waits.mjs'
import { detailsPage } from './helpers/details-page.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

const order = [
  { id: 'work', name: 'Work' },
  { id: 'default', name: 'Default' },
]
const catalog = {
  online: true,
  signedIn: true,
  models: [{ id: 'Atlas', efforts: ['medium'] }],
  defaultModel: 'Atlas',
}
const connections = {
  ...catalog,
  accounts: order.map((a) => ({ ...catalog, ...a, online: a.id === 'default' })),
}

// Identical local task and worker IDs in two projects. The second project is
// not the active one when its account wait is opened from Overview.
function project(name) {
  const p = makeProject(name, '/fixture/' + name, 'main')
  p.model = 'Atlas'
  p.effort = 'medium'
  p.accountRecommendations = { revision: 1, order }
  p.workers = order.map(({ id: accountId }, skin) => ({
    id: skin ? 'editor' : 'author',
    name: skin ? 'Sky' : 'Ada',
    role: 'Engineer',
    skin,
    accountId,
    chat: [],
  }))
  p.tasks = [
    {
      id: 'guide',
      title: 'Publish ' + name + ' guide',
      worker: 'author',
      status: 'queued',
      at: 1,
      files: 'docs/guide.md',
      deps: [],
    },
  ]
  return p
}

test('Overview opens an approved account comparison only for the current queued assignment', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for Overview checks')
  }
  t.after(() => browser.close())
  const other = project('Library')
  const p = project('Garden')
  const snapshot = () => ({
    ...connections,
    projects: [other, p].map((project) =>
      presentScheduleVersions(presentProject(project, connections), connections),
    ),
  })
  const output = await workspaceBundle({ production: true, fonts: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 700 } })
  page.setDefaultTimeout(4000)
  const calls = [],
    errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/api/state') return route.fulfill({ json: snapshot() })
    if (request.method() !== 'GET') calls.push(path)
    return route.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((initial) => {
    localStorage.setItem('relay:prefs', JSON.stringify({ start: 'overview' }))
    localStorage.setItem('relay:project', initial.projects[0].id)
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (s) => fn({ data: JSON.stringify(s) })
        window.publish(initial)
      }
      close() {}
    }
  }, snapshot())
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const publish = () => page.evaluate((s) => window.publish(s), snapshot())
  const waits = page.getByRole('region', { name: 'Work to check' })
  const row = waits.locator('.ov-signal').filter({ hasText: 'Garden' })
  const primary = row.getByRole('button', { name: /Account offline.*Publish Garden/ })
  const compare = row.getByRole('button', { name: /Compare agents/ })
  const dialog = page.getByRole('dialog')
  const picker = dialog.getByRole('combobox', { name: 'Reassign to' })
  const close = async () => {
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  await primary.waitFor()
  await compare.waitFor()
  assert.ok(await compare.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.ok(
    await row.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
    ),
  )

  // A live replacement must not receive an activation begun on an older version.
  for (const change of [
    () => (p.tasks[0].title = 'Publish Garden revision'),
    () => (p.workers[0].name = 'Updated author'),
  ]) {
    await compare.focus()
    await page.keyboard.down('Space')
    const updated = change()
    await publish()
    await row.getByText(updated, { exact: false }).waitFor()
    await page.keyboard.up('Space')
    assert.equal(await dialog.count(), 0)
  }
  await compare.press('Enter')
  await dialog.getByText(p.tasks[0].title, { exact: true }).waitFor()
  const summary = dialog.getByText('Compare agents on approved accounts', { exact: true })
  await summary.waitFor()
  assert.ok(await summary.evaluate((el) => el.closest('details').open))
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.equal(await picker.inputValue(), 'author')
  assert.ok(await dialog.getByRole('button', { name: 'Reassign task' }).isDisabled())
  const review = dialog.getByRole('button', { name: 'Review with Sky' })
  await review.waitFor()
  // The shortcut should reveal the suggestion without moving focus to it.
  assert.ok(await picker.evaluate((el) => el === document.activeElement))
  assert.ok(
    await review.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      const panel = el.closest('[role="dialog"]').getBoundingClientRect()
      return rect.top >= panel.top && rect.bottom <= panel.bottom
    }),
  )
  assert.deepEqual(calls, [])
  await dialog.getByRole('button', { name: 'Keep assignee' }).press('Enter')
  other.tasks[0].title = 'Publish Library update'
  await publish()
  await page.locator('.ov-main').getByText(other.tasks[0].title, { exact: true }).first().waitFor()
  assert.equal(await picker.count(), 0)
  await close()
  await compare.press('Enter')
  await dialog.getByRole('button', { name: 'Review with Sky' }).press('Enter')
  assert.equal(await picker.inputValue(), 'editor')
  await dialog.getByRole('region', { name: 'Reassignment review' }).waitFor()
  await close()
  p.tasks[0].title = 'Publish Garden final'
  await publish()
  await row.getByText(p.tasks[0].title, { exact: true }).waitFor()
  assert.equal(await dialog.count(), 0)

  await row.getByRole('button', { name: 'Connection settings' }).press('Enter')
  await dialog.getByRole('heading', { name: 'Connection', exact: true }).waitFor()
  await close()
  await primary.press('Enter')
  await dialog.getByText(p.tasks[0].title, { exact: true }).waitFor()
  assert.equal(await picker.count(), 0)
  await close()
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})

test('a reconnect while task details load cannot reopen a stale comparison', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const p = presentScheduleVersions(presentProject(project('Garden'), connections), connections)
  const [row] = workSignals([p], 1, connections)
  assert.ok(row.compare)
  const show = async (online) => {
    const snapshot = {
      ...connections,
      projects: [p],
      accounts: connections.accounts.map((a) => (a.id === 'work' ? { ...a, online } : a)),
    }
    await page.evaluate(([panel, s]) => window.show([s.projects[0], panel, s]), [row.compare, snapshot])
  }
  const picker = page.getByRole('combobox', { name: 'Reassign to' })
  await show(true)
  await page.getByRole('button', { name: 'Reassign', exact: true }).waitFor()
  assert.equal(await picker.count(), 0)
  await show(false)
  assert.equal(await picker.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
