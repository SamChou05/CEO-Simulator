import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function fixture() {
  const other = makeProject('Library', '/library', 'main')
  const p = makeProject('Studio', '/studio', 'main')
  const workers = ['Kai', 'Kai', 'Alex', 'Former'].map((name, skin) => ({
    id: 'worker-' + String(skin + 1).repeat(6),
    name,
    skin,
    role: 'Engineer',
    chat: [],
    archived: skin === 3,
  }))
  const [namesake, from, to, archived] = workers.map((w) => w.id)
  const now = Date.now() - 5000
  function receipt(id, text, age = 0) {
    const at = now - age * 1000
    return { id, text, from, to, kind: 'message', state: 'acted', at, receivedAt: at + 1, actedAt: at + 2 }
  }
  p.workers = workers
  p.messages = [
    { ...receipt('manual', 'Personal reminder'), from: undefined, createdByUser: true },
    { ...receipt('archived', 'Former colleague'), to: archived },
    {
      id: 'dismissed',
      kind: 'message',
      text: 'Withdrawn reminder',
      from,
      to,
      at: now,
      state: 'sent',
      dismissed: true,
    },
    { ...receipt('other', 'Different connection'), from: namesake },
    { ...receipt('scoped', 'Studio release review'), task: 'draft' },
    ...Array.from({ length: 125 }, (_, i) => receipt('update-' + i, 'Delivery update ' + i, i + 1)),
    receipt('deep', 'Confirm the release window', 200),
  ]
  // Start in a different project with matching local IDs.
  other.workers = workers
  other.messages = [{ ...receipt('deep', 'Library release review'), task: 'draft' }]
  for (const project of [other, p]) {
    const at = now - 300000
    project.tasks = [
      { id: 'draft', worker: from, title: 'Prepare release', status: 'completed', at, deps: [] },
    ]
    project.missions = [{ id: 'release', goal: 'Ship release', at, steps: [{ id: 'plan', task: 'draft' }] }]
  }
  return { projects: [other, p], online: true, signedIn: true, models: [] }
}

test('Map focuses a deep receipt and clears only the mission filter that excludes it', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 1366, height: 840 } })
  page.setDefaultTimeout(5000)
  const output = await workspaceBundle({ production: true })
  const snapshot = fixture()
  const calls = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => {
    const req = r.request(),
      path = new URL(req.url()).pathname
    if (path === '/')
      return r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path.startsWith('/api/')) calls.push(path === '/api/action' ? req.postDataJSON().type : path)
    if (path === '/api/state') return r.fulfill({ json: snapshot })
    return r.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((initial) => {
    localStorage.setItem('relay:project', initial.projects[0].id)
    localStorage.setItem('relay:view', 'list')
    localStorage.setItem('relay:prefs', JSON.stringify({ start: 'last' }))
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (value) => fn({ data: JSON.stringify(value) })
        window.publish(initial)
      }
      close() {}
    }
  }, snapshot)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })

  const filter = (name) => page.getByRole('group', { name: 'Missions in ' + name }).getByRole('combobox')
  const messages = page.locator('nav').getByRole('button', { name: 'Messages', exact: true })
  await filter('Library').selectOption('release')
  await page.locator('.project-name').filter({ hasText: 'Studio' }).click()
  await filter('Studio').selectOption('release')
  await page.locator('.project-name').filter({ hasText: 'Library' }).click()
  await messages.click()
  const dialog = page.getByRole('dialog')
  const show = dialog.getByRole('button', { name: /^Show on Map/ })
  async function open(text) {
    await page.locator('button.record').filter({ hasText: text }).click()
    await dialog.getByText(text, { exact: true }).waitFor()
  }
  for (const text of ['Personal reminder', 'Former colleague', 'Withdrawn reminder']) {
    await open(text)
    assert.equal(await show.count(), 0, text)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  const target = 'Confirm the release window'
  await open(target)
  assert.deepEqual(calls, [])
  await dialog.getByRole('button', { name: 'Show on Map · All missions', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  const map = page.getByRole('region', { name: 'Team map' })
  await map.getByRole('button', { name: 'Messages', exact: true, pressed: true }).waitFor()
  assert.equal(await filter('Studio').inputValue(), '')
  const selected = map.locator('.team-map-link[aria-pressed=true]')
  assert.match(await selected.getAttribute('aria-label'), /222222/)
  const row = map.locator('.mi-row:focus').filter({ hasText: target })
  await row.waitFor()
  assert.ok((await map.locator('.mi-row').count()) < 100)
  await page.keyboard.press('Enter')
  await dialog.getByText(target, { exact: true }).waitFor()

  // Library has the same receipt and mission IDs. Its scoped link must retain its filter.
  await page.keyboard.press('Escape')
  await messages.click()
  const scoped = 'Library release review'
  await open(scoped)
  await dialog.getByRole('button', { name: 'Show on Map', exact: true }).click()
  await map.locator('.mi-row:focus').filter({ hasText: scoped }).waitFor()
  assert.equal(await filter('Library').inputValue(), 'release')

  // A replacement between Space down and up must not redirect the jump.
  await page.keyboard.press('Enter')
  await dialog.getByText(scoped, { exact: true }).waitFor()
  await show.focus()
  await page.keyboard.down('Space')
  const replacement = snapshot.projects[0].messages[0]
  Object.assign(replacement, { from: 'worker-111111', text: 'Updated Library review', at: Date.now() })
  await page.evaluate((state) => window.publish(state), snapshot)
  await dialog.getByText(replacement.text, { exact: true }).waitFor()
  await page.keyboard.up('Space')
  assert.ok(await dialog.isVisible())
  assert.equal(await show.evaluate((el) => el === document.activeElement), false)
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})
